import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.VERCEL
    ? path.join('/tmp', 'fieldgrid-data')
    : path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'fieldgrid.db');
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function runInTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('Admin', 'Dispatcher', 'Technician', 'Client')),
      phone TEXT NOT NULL DEFAULT '',
      specialty TEXT NOT NULL DEFAULT '',
      avatar_url TEXT,
      client_id INTEGER,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_code TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('Corporate', 'Individual')),
      name TEXT NOT NULL,
      contact_person TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      tax_id TEXT NOT NULL DEFAULT '',
      billing_address TEXT NOT NULL DEFAULT '',
      payment_terms TEXT NOT NULL DEFAULT 'Net 15',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      branch_code TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL,
      city TEXT NOT NULL DEFAULT '',
      site_contact TEXT NOT NULL DEFAULT '',
      site_phone TEXT NOT NULL DEFAULT '',
      access_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      brand_model TEXT NOT NULL DEFAULT '',
      serial_number TEXT NOT NULL DEFAULT '',
      mac_address TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT '',
      install_date TEXT NOT NULL DEFAULT '',
      warranty_expiry TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Active',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS amc_contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_number TEXT NOT NULL UNIQUE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      tier TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      included_hours REAL NOT NULL DEFAULT 0,
      used_hours REAL NOT NULL DEFAULT 0,
      included_visits INTEGER NOT NULL DEFAULT 0,
      used_visits INTEGER NOT NULL DEFAULT 0,
      annual_fee REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Active',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'pcs',
      unit_cost REAL NOT NULL DEFAULT 0,
      selling_price REAL NOT NULL DEFAULT 0,
      qty_on_hand INTEGER NOT NULL DEFAULT 0,
      qty_reserved INTEGER NOT NULL DEFAULT 0,
      reorder_level INTEGER NOT NULL DEFAULT 5,
      serial_tracked INTEGER NOT NULL DEFAULT 0,
      supplier_name TEXT NOT NULL DEFAULT '',
      location_bin TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
      movement_type TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      reference_type TEXT NOT NULL,
      reference_id TEXT NOT NULL DEFAULT '',
      serial_batch_notes TEXT NOT NULL DEFAULT '',
      performed_by TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restock_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      draft_number TEXT NOT NULL UNIQUE,
      supplier_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft',
      items_json TEXT NOT NULL,
      total_estimated_cost REAL NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_number TEXT NOT NULL UNIQUE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft',
      discount_amount REAL NOT NULL DEFAULT 0,
      tax_rate REAL NOT NULL DEFAULT 16,
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      payment_terms TEXT NOT NULL DEFAULT 'Net 15',
      valid_until TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      converted_invoice_id INTEGER,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quote_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
      stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
      item_type TEXT NOT NULL CHECK(item_type IN ('Stock', 'Service')),
      description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL UNIQUE,
      quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
      ticket_id INTEGER,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft',
      discount_amount REAL NOT NULL DEFAULT 0,
      tax_rate REAL NOT NULL DEFAULT 16,
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      amount_paid REAL NOT NULL DEFAULT 0,
      balance_due REAL NOT NULL DEFAULT 0,
      payment_terms TEXT NOT NULL DEFAULT 'Net 15',
      due_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
      item_type TEXT NOT NULL CHECK(item_type IN ('Stock', 'Service')),
      description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL UNIQUE,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      method TEXT NOT NULL,
      reference TEXT NOT NULL,
      amount REAL NOT NULL,
      payment_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Completed',
      notes TEXT NOT NULL DEFAULT '',
      recorded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_number TEXT NOT NULL UNIQUE,
      ticket_code TEXT UNIQUE,
      requester_email TEXT NOT NULL DEFAULT '',
      external_message_id TEXT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
      amc_contract_id INTEGER REFERENCES amc_contracts(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Support',
      priority TEXT NOT NULL DEFAULT 'Medium',
      status TEXT NOT NULL DEFAULT 'New',
      assigned_tech_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      sla_cutoff_at TEXT NOT NULL,
      sla_warning_sent INTEGER NOT NULL DEFAULT 0,
      sla_breach_sent INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS jobcards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jobcard_number TEXT NOT NULL UNIQUE,
      ticket_id INTEGER NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
      technician_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      scheduled_start TEXT NOT NULL,
      scheduled_end TEXT NOT NULL,
      cutoff_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Scheduled',
      checklist_json TEXT NOT NULL DEFAULT '[]',
      diagnosis TEXT NOT NULL DEFAULT '',
      work_summary TEXT NOT NULL DEFAULT '',
      technician_notes TEXT NOT NULL DEFAULT '',
      photos_json TEXT NOT NULL DEFAULT '[]',
      client_signoff_name TEXT,
      client_signoff_at TEXT,
      hours_logged REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobcard_parts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jobcard_id INTEGER NOT NULL REFERENCES jobcards(id) ON DELETE CASCADE,
      stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'Reserved',
      serial_numbers TEXT NOT NULL DEFAULT '',
      unit_price REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_timeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      event_type TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
      recipient_email TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      event_type TEXT NOT NULL,
      subject TEXT NOT NULL,
      body_preview TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'ServerMail',
      delivery_status TEXT NOT NULL DEFAULT 'Delivered',
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inbound_emails (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL UNIQUE,
      from_email TEXT NOT NULL,
      from_name TEXT NOT NULL DEFAULT '',
      to_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      body_text TEXT NOT NULL DEFAULT '',
      matched_client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      action_taken TEXT NOT NULL,
      source_channel TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      direction TEXT NOT NULL CHECK(direction IN ('inbound', 'outbound', 'internal_note')),
      is_internal INTEGER NOT NULL DEFAULT 0,
      sender_email TEXT NOT NULL DEFAULT '',
      sender_name TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      body_text TEXT NOT NULL DEFAULT '',
      stripped_reply_text TEXT NOT NULL DEFAULT '',
      message_id_header TEXT NOT NULL DEFAULT '',
      in_reply_to_header TEXT NOT NULL DEFAULT '',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
  `);

  // Safe column migration for existing SQLite files
  const ticketCols = db.prepare('PRAGMA table_info(tickets)').all() as Array<{ name: string }>;
  const colNames = new Set(ticketCols.map((c) => c.name));
  if (!colNames.has('ticket_code')) {
    db.exec('ALTER TABLE tickets ADD COLUMN ticket_code TEXT;');
  }
  if (!colNames.has('requester_email')) {
    db.exec("ALTER TABLE tickets ADD COLUMN requester_email TEXT NOT NULL DEFAULT '';");
  }
  if (!colNames.has('external_message_id')) {
    db.exec('ALTER TABLE tickets ADD COLUMN external_message_id TEXT;');
  }

  // Migrate ticket_messages CHECK constraint if existing table lacks 'internal_note'
  const tmDef = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ticket_messages'")
    .get() as { sql: string } | undefined;
  if (tmDef && !tmDef.sql.includes("'internal_note'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE ticket_messages_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        direction TEXT NOT NULL CHECK(direction IN ('inbound', 'outbound', 'internal_note')),
        is_internal INTEGER NOT NULL DEFAULT 0,
        sender_email TEXT NOT NULL DEFAULT '',
        sender_name TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL DEFAULT '',
        stripped_reply_text TEXT NOT NULL DEFAULT '',
        message_id_header TEXT NOT NULL DEFAULT '',
        in_reply_to_header TEXT NOT NULL DEFAULT '',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      INSERT INTO ticket_messages_v2 (id, ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
      SELECT id, ticket_id, CASE WHEN is_internal = 1 THEN 'internal_note' ELSE direction END, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at
      FROM ticket_messages;
      DROP TABLE ticket_messages;
      ALTER TABLE ticket_messages_v2 RENAME TO ticket_messages;
      PRAGMA foreign_keys = ON;
    `);
  }

  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
  if (countRow.cnt === 0) {
    seedDatabase();
  }

  // Ensure every ticket has a unique TKT-10XX ticket_code and requester_email
  const missingCodeRows = db
    .prepare("SELECT id, ticket_number FROM tickets WHERE ticket_code IS NULL OR ticket_code = '' ORDER BY id ASC")
    .all() as Array<{ id: number; ticket_number: string }>;
  for (const row of missingCodeRows) {
    const code = /^TKT-\d{4}$/i.test(row.ticket_number)
      ? row.ticket_number.toUpperCase()
      : `TKT-${1000 + row.id}`;
    db.prepare('UPDATE tickets SET ticket_code = ? WHERE id = ?').run(code, row.id);
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_ticket_code ON tickets(ticket_code) WHERE ticket_code IS NOT NULL;',
  );
  db.exec(`
    UPDATE tickets
    SET requester_email = COALESCE(
      (SELECT email FROM clients WHERE clients.id = tickets.client_id),
      ''
    )
    WHERE requester_email IS NULL OR requester_email = '';
  `);

  const inboundCount = db.prepare('SELECT COUNT(*) as cnt FROM inbound_emails').get() as {
    cnt: number;
  };
  if (inboundCount.cnt === 0) {
    const sampleTicket = db
      .prepare('SELECT id, client_id FROM tickets ORDER BY id DESC LIMIT 1')
      .get() as { id: number; client_id: number } | undefined;
    if (sampleTicket) {
      db.prepare(
        `INSERT INTO inbound_emails (message_id, from_email, from_name, to_email, subject, body_text, matched_client_id, ticket_id, action_taken, source_channel, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Ticket Created', 'Webhook', ?)`,
      ).run(
        `<seed-inbound-045@savannahclinic.org>`,
        'facilities@savannahclinic.org',
        'Dr. Samuel Ochieng',
        'helpdesk@codexict.co.ke',
        'Pharmacy Biometric Reader Time-Sync Drift',
        'Hi Codex ICT Helpdesk, our ZKTeco SpeedFace terminal at Westlands Main Clinic is failing to push evening shift logs to the attendance server. Please assist.',
        sampleTicket.client_id,
        sampleTicket.id,
        isoOffset(-20),
      );
    }
  }

  // Seed initial unified conversation messages if ticket_messages is empty
  const msgCount = db.prepare('SELECT COUNT(*) as cnt FROM ticket_messages').get() as { cnt: number };
  if (msgCount.cnt === 0) {
    const seededTickets = db
      .prepare(
        `SELECT t.id, t.ticket_code, t.title, t.description, t.created_at, c.email as client_email, c.contact_person as client_contact
         FROM tickets t JOIN clients c ON c.id = t.client_id`,
      )
      .all() as Array<{
      id: number;
      ticket_code: string;
      title: string;
      description: string;
      created_at: string;
      client_email: string;
      client_contact: string;
    }>;

    const insMsg = db.prepare(
      `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
    );

    for (const st of seededTickets) {
      const rootMsgId = `<${st.ticket_code.toLowerCase()}-init@codexict.co.ke>`;
      db.prepare('UPDATE tickets SET external_message_id = COALESCE(external_message_id, ?) WHERE id = ?').run(
        rootMsgId,
        st.id,
      );
      insMsg.run(
        st.id,
        'inbound',
        0,
        st.client_email,
        st.client_contact,
        st.title,
        st.description,
        st.description,
        rootMsgId,
        '',
        st.created_at,
      );
      insMsg.run(
        st.id,
        'outbound',
        0,
        'helpdesk@codexict.co.ke',
        'FieldGrid Support Desk',
        `[${st.ticket_code}] Ticket Logged — ${st.title}`,
        `Hello ${st.client_contact}, your ticket [${st.ticket_code}] has been logged. Reply directly to this email to add updates.`,
        `Hello ${st.client_contact}, your ticket [${st.ticket_code}] has been logged. Reply directly to this email to add updates.`,
        `<${st.ticket_code.toLowerCase()}-ack@codexict.co.ke>`,
        rootMsgId,
        new Date(new Date(st.created_at).getTime() + 60_000).toISOString(),
      );
    }
  }
}

function isoOffset(minutesFromNow: number): string {
  return new Date(Date.now() + minutesFromNow * 60_000).toISOString();
}

function dateOffset(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString().slice(0, 10);
}

function seedDatabase(): void {
  const now = new Date().toISOString();
  const demoPassHash = hashPassword('FieldGrid#2026');

  runInTransaction(() => {
    // 1. Clients
    const insertClient = db.prepare(`
      INSERT INTO clients (client_code, type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const c1 = Number(
      insertClient.run(
        'CL-1001',
        'Corporate',
        'Meridian Logistics Ltd',
        'Grace Wanjiku',
        'it-ops@meridianlogistics.co.ke',
        '+254 712 401 880',
        'P051482910K',
        'Plot 42, Mombasa Road Industrial Park, Nairobi',
        'Net 15',
        'Primary enterprise logistics account. 24/7 NOC & warehouse CCTV coverage.',
        now,
      ).lastInsertRowid,
    );
    const c2 = Number(
      insertClient.run(
        'CL-1002',
        'Corporate',
        'Savannah Health Clinic',
        'Dr. Samuel Ochieng',
        'facilities@savannahclinic.org',
        '+254 722 918 334',
        'P051990211M',
        '2nd Floor, Cedar Medical Plaza, Westlands, Nairobi',
        'Net 30',
        'Medical EMR network & access control SLA client.',
        now,
      ).lastInsertRowid,
    );
    const c3 = Number(
      insertClient.run(
        'CL-1003',
        'Corporate',
        'Apex Financial Tower',
        'Brenda Mutua',
        'b.mutua@apexfintower.com',
        '+254 733 551 290',
        'P051228419Z',
        'Upper Hill Road, Tower B, Floor 14, Nairobi',
        'Net 15',
        'Fiber core backbone, redundant firewalls, and executive floor VoIP.',
        now,
      ).lastInsertRowid,
    );
    const c4 = Number(
      insertClient.run(
        'CL-1004',
        'Individual',
        'Dr. Peter Kamau Residence',
        'Dr. Peter Kamau',
        'pkamau.home@gmail.com',
        '+254 701 882 140',
        'A004918221X',
        '48 Jacaranda Close, Karen, Nairobi',
        'Due on Receipt',
        'Smart home Wi-Fi 6 mesh, perimeter Hikvision CCTV, and solar hybrid UPS.',
        now,
      ).lastInsertRowid,
    );

    // 2. Users (Admin, Dispatcher, 2 Technicians, Client user linked to Meridian Logistics)
    const insertUser = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, phone, specialty, avatar_url, client_id, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    insertUser.run(
      'Evelyn Njeri',
      'admin@fieldgrid.io',
      demoPassHash,
      'Admin',
      '+254 710 100 001',
      'Operations & Finance Director',
      null,
      null,
      now,
    );
    insertUser.run(
      'Marcus Kiprop',
      'dispatch@fieldgrid.io',
      demoPassHash,
      'Dispatcher',
      '+254 710 100 002',
      'NOC & SLA Dispatch Lead',
      null,
      null,
      now,
    );
    const tech1Id = Number(
      insertUser.run(
        'Sarah Jenkins',
        'sarah.tech@fieldgrid.io',
        demoPassHash,
        'Technician',
        '+254 710 100 003',
        'Core Switching, Fiber & Structured Cabling',
        '/src/assets/images/avatar_lead_tech_1797359004512.jpg',
        null,
        now,
      ).lastInsertRowid,
    );
    const tech2Id = Number(
      insertUser.run(
        'David Otieno',
        'david.tech@fieldgrid.io',
        demoPassHash,
        'Technician',
        '+254 710 100 004',
        'IP CCTV, Biometrics & Power Backup',
        null,
        null,
        now,
      ).lastInsertRowid,
    );
    insertUser.run(
      'Grace Wanjiku',
      'it-ops@meridianlogistics.co.ke',
      demoPassHash,
      'Client',
      '+254 712 401 880',
      'Client Portal Manager',
      null,
      c1,
      now,
    );

    // 3. Sites
    const insertSite = db.prepare(`
      INSERT INTO sites (client_id, name, branch_code, address, city, site_contact, site_phone, access_notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const s1 = Number(
      insertSite.run(
        c1,
        'Meridian HQ & Dispatch Hub',
        'MRD-HQ',
        'Plot 42, Mombasa Road Industrial Park',
        'Nairobi',
        'Grace Wanjiku',
        '+254 712 401 880',
        'Sign in at Security Gate B; server room key held by IT desk.',
        now,
      ).lastInsertRowid,
    );
    const s2 = Number(
      insertSite.run(
        c1,
        'Meridian Cold Chain Warehouse',
        'MRD-W2',
        'Gate 7, Jomo Kenyatta Cargo Corridor',
        'Nairobi',
        'Joseph Karanja',
        '+254 720 311 490',
        'High-vis vest required on loading bay floor. Scissor lift on-site.',
        now,
      ).lastInsertRowid,
    );
    const s3 = Number(
      insertSite.run(
        c2,
        'Westlands Main Clinic',
        'SHC-WL',
        '2nd Floor, Cedar Medical Plaza, Westlands',
        'Nairobi',
        'Dr. Samuel Ochieng',
        '+254 722 918 334',
        'Quiet work after 18:00 for reception rack; emergency clinic 24/7.',
        now,
      ).lastInsertRowid,
    );
    const s4 = Number(
      insertSite.run(
        c3,
        'Apex Tower Floor 14 NOC',
        'APX-14',
        'Upper Hill Road, Tower B, Floor 14',
        'Nairobi',
        'Brenda Mutua',
        '+254 733 551 290',
        'Biometric elevator clearance required via building concierge.',
        now,
      ).lastInsertRowid,
    );
    const s5 = Number(
      insertSite.run(
        c4,
        'Kamau Karen Residence',
        'KMR-01',
        '48 Jacaranda Close, Karen',
        'Nairobi',
        'Dr. Peter Kamau',
        '+254 701 882 140',
        'Call 15 mins prior to arrival for main gate remote.',
        now,
      ).lastInsertRowid,
    );

    // 4. Assets
    const insertAsset = db.prepare(`
      INSERT INTO assets (site_id, client_id, name, category, brand_model, serial_number, mac_address, ip_address, install_date, warranty_expiry, status, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const a1 = Number(
      insertAsset.run(
        s1,
        c1,
        'Core Distribution Switch SW-01',
        'Networking',
        'Ubiquiti UniFi Pro 48 PoE',
        'UBNT-48P-992104',
        '74:AC:B9:44:12:08',
        '10.20.0.2',
        dateOffset(-410),
        dateOffset(320),
        'Active',
        'Primary rack MDF switch feeding floors 1-3 and AP trunks.',
        now,
      ).lastInsertRowid,
    );
    const a2 = Number(
      insertAsset.run(
        s2,
        c1,
        'Warehouse Perimeter NVR-01',
        'Security / CCTV',
        'Hikvision DS-7732NI-M4/16P',
        'HKV-7732-881203',
        'C0:56:E3:90:1B:4A',
        '10.20.40.10',
        dateOffset(-290),
        dateOffset(440),
        'Maintenance',
        '16-channel PoE NVR monitoring loading bays 1-8.',
        now,
      ).lastInsertRowid,
    );
    const a3 = Number(
      insertAsset.run(
        s3,
        c2,
        'EMR Server Rack Online UPS',
        'Power & UPS',
        'APC Smart-UPS SRT 3000VA RM',
        'AS2418903112',
        '00:C0:B7:6E:21:99',
        '192.168.10.250',
        dateOffset(-620),
        dateOffset(45),
        'Active',
        'Battery pack health check due next quarter.',
        now,
      ).lastInsertRowid,
    );
    const a4 = Number(
      insertAsset.run(
        s4,
        c3,
        'Edge Perimeter Firewall HA-A',
        'Networking',
        'Fortinet FortiGate 100F',
        'FG100FTK23009182',
        '90:6C:AC:11:02:F0',
        '172.16.1.1',
        dateOffset(-180),
        dateOffset(550),
        'Active',
        'Dual-WAN ISP failover (Liquid + Safaricom Fiber).',
        now,
      ).lastInsertRowid,
    );
    const a5 = Number(
      insertAsset.run(
        s3,
        c2,
        'Pharmacy Door Biometric Reader',
        'Access Control',
        'ZKTeco SpeedFace-V5L',
        'ZKT-V5L-77219',
        '00:17:61:A2:33:8D',
        '192.168.10.145',
        dateOffset(-210),
        dateOffset(155),
        'Active',
        'Linked to magnetic lock & staff attendance server.',
        now,
      ).lastInsertRowid,
    );
    const a6 = Number(
      insertAsset.run(
        s5,
        c4,
        'Perimeter Dome Camera Cluster',
        'Security / CCTV',
        'Axis M3085-V Dome (8x)',
        'ACCC8E119204',
        'AC:CC:8E:11:92:04',
        '192.168.50.31',
        dateOffset(-90),
        dateOffset(640),
        'Active',
        'Driveway, rear garden, and gate coverage.',
        now,
      ).lastInsertRowid,
    );

    // 5. AMC Contracts
    const insertAmc = db.prepare(`
      INSERT INTO amc_contracts (contract_number, client_id, site_id, title, tier, start_date, end_date, included_hours, used_hours, included_visits, used_visits, annual_fee, status, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const amc1 = Number(
      insertAmc.run(
        'AMC-2026-001',
        c1,
        s1,
        'Meridian Enterprise 24/7 Infrastructure SLA',
        'Gold 24/7',
        dateOffset(-220),
        dateOffset(145),
        120,
        74.5,
        24,
        15,
        4800,
        'Active',
        '2-hour critical response cutoff across HQ and Cold Chain Warehouse.',
        now,
      ).lastInsertRowid,
    );
    insertAmc.run(
      'AMC-2026-002',
      c2,
      s3,
      'Savannah Clinic Network & Power Care',
      'Silver Business',
      dateOffset(-340),
      dateOffset(25),
      60,
      52,
      12,
      10,
      2650,
      'Expiring Soon',
      'Renewal proposal pending sign-off before end of month.',
      now,
    );
    insertAmc.run(
      'AMC-2026-003',
      c3,
      s4,
      'Apex Tower Core Firewall & VoIP Support',
      'Gold 24/7',
      dateOffset(-95),
      dateOffset(270),
      96,
      18,
      18,
      4,
      5400,
      'Active',
      'Includes quarterly firmware audit and HA failover drill.',
      now,
    );

    // 6. Stock Items (10 realistic ICT/Security SKUs, 3 below/at reorder level)
    const insertStock = db.prepare(`
      INSERT INTO stock_items (sku, name, category, unit, unit_cost, selling_price, qty_on_hand, qty_reserved, reorder_level, serial_tracked, supplier_name, location_bin, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const st1 = Number(
      insertStock.run(
        'NET-UBNT-48P',
        'Ubiquiti UniFi Pro 48 PoE Switch',
        'Networking',
        'unit',
        780,
        1095,
        4,
        1,
        2,
        1,
        'Redington ICT Distributors',
        'Rack A-01',
        now,
      ).lastInsertRowid,
    );
    const st2 = Number(
      insertStock.run(
        'CAB-CAT6A-305',
        'Siemon Cat6A Shielded UTP Box (305m)',
        'Cabling',
        'box',
        145,
        215,
        2,
        0,
        5,
        0,
        'East Africa Cables Pro',
        'Bay B-04',
        now,
      ).lastInsertRowid,
    ); // LOW STOCK
    const st3 = Number(
      insertStock.run(
        'SEC-HKV-4KDM',
        'Hikvision 4MP AcuSense Dome IP Camera',
        'Security / CCTV',
        'unit',
        92,
        148,
        14,
        2,
        6,
        1,
        'SecurTech Distribution',
        'Shelf C-02',
        now,
      ).lastInsertRowid,
    );
    const st4 = Number(
      insertStock.run(
        'PWR-APC-BATT',
        'APC RBC152 Replacement Battery Cartridge',
        'Power & UPS',
        'unit',
        165,
        245,
        1,
        1,
        4,
        1,
        'PowerGrid Supplies Ltd',
        'Floor D-01',
        now,
      ).lastInsertRowid,
    ); // LOW STOCK
    const st5 = Number(
      insertStock.run(
        'NET-MIK-RB5009',
        'MikroTik RB5009UG+S+IN Heavy Duty Router',
        'Networking',
        'unit',
        185,
        265,
        6,
        0,
        3,
        1,
        'Redington ICT Distributors',
        'Rack A-03',
        now,
      ).lastInsertRowid,
    );
    const st6 = Number(
      insertStock.run(
        'CAB-RJ45-100',
        'Pass-Through Cat6A Shielded RJ45 Plugs (100pk)',
        'Cabling',
        'pack',
        22,
        38,
        3,
        0,
        8,
        0,
        'East Africa Cables Pro',
        'Bin B-11',
        now,
      ).lastInsertRowid,
    ); // LOW STOCK
    const st7 = Number(
      insertStock.run(
        'FIB-SFP-10G',
        '10GBASE-LR SFP+ Single-Mode Transceiver',
        'Fiber Optics',
        'unit',
        34,
        62,
        18,
        2,
        6,
        1,
        'Redington ICT Distributors',
        'Bin A-09',
        now,
      ).lastInsertRowid,
    );
    const st8 = Number(
      insertStock.run(
        'SEC-NVR-16CH',
        'Hikvision 16-Ch 4K PoE NVR (4TB Preloaded)',
        'Security / CCTV',
        'unit',
        340,
        490,
        5,
        0,
        2,
        1,
        'SecurTech Distribution',
        'Shelf C-01',
        now,
      ).lastInsertRowid,
    );

    const insertMove = db.prepare(`
      INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMove.run(st1, 'Stock In', 5, 'PO', 'PO-8841', 'SN: UBNT-48P-992110..14', 'Evelyn Njeri', 'Quarterly switch replenishment', now);
    insertMove.run(st1, 'Reserved', -1, 'Jobcard', 'JC-2026-002', 'SN: UBNT-48P-992110', 'Marcus Kiprop', 'Reserved for Meridian HQ rack upgrade', now);
    insertMove.run(st3, 'Reserved', -2, 'Jobcard', 'JC-2026-003', 'SN: HKV-4M-3011..12', 'David Otieno', 'Reserved for Cold Chain loading bay expansion', now);
    insertMove.run(st4, 'Reserved', -1, 'Jobcard', 'JC-2026-004', 'SN: APC-RBC-4410', 'Sarah Jenkins', 'UPS battery swap at Savannah Clinic', now);
    insertMove.run(st2, 'Issued', -3, 'Jobcard', 'JC-2026-001', 'Batch B-2026-09', 'Sarah Jenkins', 'Used for Apex Tower Floor 14 structured cabling', now);

    // 7. Quotes
    const insertQuote = db.prepare(`
      INSERT INTO quotes (quote_number, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, payment_terms, valid_until, notes, converted_invoice_id, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertQuoteItem = db.prepare(`
      INSERT INTO quote_items (quote_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const q1 = Number(
      insertQuote.run(
        'QT-2026-101',
        c1,
        s2,
        'Cold Chain Loading Bay 4K CCTV Expansion',
        'Approved',
        50,
        16,
        1351,
        208.16,
        1509.16,
        'Net 15',
        dateOffset(20),
        'Includes mounting brackets, conduit dressing, and NVR channel calibration.',
        null,
        'Evelyn Njeri',
        now,
      ).lastInsertRowid,
    );
    insertQuoteItem.run(q1, st3, 'Stock', 'Hikvision 4MP AcuSense Dome IP Camera', 4, 148, 592);
    insertQuoteItem.run(q1, st2, 'Stock', 'Siemon Cat6A Shielded UTP Box (305m)', 1, 215, 215);
    insertQuoteItem.run(q1, st6, 'Stock', 'Pass-Through Cat6A Shielded RJ45 Plugs (100pk)', 1, 38, 38);
    insertQuoteItem.run(q1, null, 'Service', 'Field Installation, Conduit Work & NVR Commissioning', 1, 506, 506);

    const q2 = Number(
      insertQuote.run(
        'QT-2026-102',
        c2,
        s3,
        'Savannah Clinic Annual SLA Renewal & UPS Battery Service',
        'Sent',
        0,
        16,
        2895,
        463.2,
        3358.2,
        'Net 30',
        dateOffset(14),
        'Annual preventive maintenance contract renewal + APC battery cartridge.',
        null,
        'Evelyn Njeri',
        now,
      ).lastInsertRowid,
    );
    insertQuoteItem.run(q2, st4, 'Stock', 'APC RBC152 Replacement Battery Cartridge', 1, 245, 245);
    insertQuoteItem.run(q2, null, 'Service', 'Silver Business AMC (12 Months, 12 Preventive Visits)', 1, 2650, 2650);

    // 8. Invoices + Payments
    const insertInv = db.prepare(`
      INSERT INTO invoices (invoice_number, quote_id, ticket_id, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, amount_paid, balance_due, payment_terms, due_date, notes, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertInvItem = db.prepare(`
      INSERT INTO invoice_items (invoice_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const inv1 = Number(
      insertInv.run(
        'INV-2026-201',
        null,
        null,
        c3,
        s4,
        'Apex Tower Floor 14 Rack Remediation & 10G Fiber Uplinks',
        'Paid',
        0,
        16,
        1589,
        254.24,
        1843.24,
        1843.24,
        0,
        'Net 15',
        dateOffset(-5),
        'Completed & signed off by Brenda Mutua.',
        'Evelyn Njeri',
        now,
      ).lastInsertRowid,
    );
    insertInvItem.run(inv1, st1, 'Stock', 'Ubiquiti UniFi Pro 48 PoE Switch', 1, 1095, 1095);
    insertInvItem.run(inv1, st7, 'Stock', '10GBASE-LR SFP+ Single-Mode Transceiver', 2, 62, 124);
    insertInvItem.run(inv1, null, 'Service', 'Rack Dressing, Patch Panel Labeling & Fluke Certification', 1, 370, 370);

    const inv2 = Number(
      insertInv.run(
        'INV-2026-202',
        null,
        null,
        c1,
        s1,
        'Meridian HQ Core Switch & Failover Router Deployment',
        'Partially Paid',
        100,
        16,
        1360,
        201.6,
        1461.6,
        800,
        661.6,
        'Net 15',
        dateOffset(9),
        '55% deposit received via bank EFT. Balance due on handover.',
        'Evelyn Njeri',
        now,
      ).lastInsertRowid,
    );
    insertInvItem.run(inv2, st1, 'Stock', 'Ubiquiti UniFi Pro 48 PoE Switch', 1, 1095, 1095);
    insertInvItem.run(inv2, st5, 'Stock', 'MikroTik RB5009UG+S+IN Heavy Duty Router', 1, 265, 265);

    const inv3 = Number(
      insertInv.run(
        'INV-2026-203',
        null,
        null,
        c4,
        s5,
        'Kamau Residence Perimeter Dome Cameras & NVR Setup',
        'Overdue',
        0,
        16,
        786,
        125.76,
        911.76,
        0,
        911.76,
        'Due on Receipt',
        dateOffset(-6),
        'Reminder emailed to client.',
        'Evelyn Njeri',
        now,
      ).lastInsertRowid,
    );
    insertInvItem.run(inv3, st8, 'Stock', 'Hikvision 16-Ch 4K PoE NVR (4TB Preloaded)', 1, 490, 490);
    insertInvItem.run(inv3, st3, 'Stock', 'Hikvision 4MP AcuSense Dome IP Camera', 2, 148, 296);

    const insertPayment = db.prepare(`
      INSERT INTO payments (receipt_number, invoice_id, client_id, method, reference, amount, payment_date, status, notes, recorded_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertPayment.run(
      'RCP-2026-501',
      inv1,
      c3,
      'Bank Transfer',
      'KCB-EFT-9084112',
      1843.24,
      dateOffset(-7),
      'Completed',
      'Full settlement cleared',
      'Evelyn Njeri',
      now,
    );
    insertPayment.run(
      'RCP-2026-502',
      inv2,
      c1,
      'Mobile Money',
      'MPESA-UJL92K10X',
      800,
      dateOffset(-2),
      'Completed',
      'Initial mobilization deposit',
      'Evelyn Njeri',
      now,
    );

    // 9. Tickets & Jobcards with realistic SLA cutoff timelines
    const insertTicket = db.prepare(`
      INSERT INTO tickets (ticket_number, client_id, site_id, asset_id, amc_contract_id, title, description, category, priority, status, assigned_tech_id, sla_cutoff_at, sla_warning_sent, sla_breach_sent, created_by, created_at, updated_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertJobcard = db.prepare(`
      INSERT INTO jobcards (jobcard_number, ticket_id, technician_id, scheduled_start, scheduled_end, cutoff_at, status, checklist_json, diagnosis, work_summary, technician_notes, photos_json, client_signoff_name, client_signoff_at, hours_logged, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertJcPart = db.prepare(`
      INSERT INTO jobcard_parts (jobcard_id, stock_item_id, quantity, status, serial_numbers, unit_price, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertTimeline = db.prepare(`
      INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertNotif = db.prepare(`
      INSERT INTO notification_logs (ticket_id, recipient_email, recipient_name, event_type, subject, body_preview, provider, delivery_status, error_message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // Ticket 1: Completed with Before/After Rack Photos & Sign-off
    const t1 = Number(
      insertTicket.run(
        'TKT-2026-041',
        c3,
        s4,
        a4,
        null,
        'Floor 14 MDF Rack Re-Cabling & 10G Switch Cutover',
        'Replace failing distribution switch, re-terminate patch panels, label 48 ports, and certify 10G fiber uplinks.',
        'Installation',
        'High',
        'Completed',
        tech1Id,
        isoOffset(-140),
        0,
        0,
        'Marcus Kiprop',
        isoOffset(-420),
        isoOffset(-160),
        isoOffset(-160),
      ).lastInsertRowid,
    );
    const jc1 = Number(
      insertJobcard.run(
        'JC-2026-001',
        t1,
        tech1Id,
        isoOffset(-360),
        isoOffset(-180),
        isoOffset(-140),
        'Completed',
        JSON.stringify([
          { id: 'c1', label: 'Backup existing switch VLAN configuration', done: true },
          { id: 'c2', label: 'Remove legacy patch cords and clean rack rails', done: true },
          { id: 'c3', label: 'Install UniFi Pro 48 PoE & 10G SFP+ uplinks', done: true },
          { id: 'c4', label: 'Dress Cat6A patch cables & verify link telemetry', done: true },
        ]),
        'Legacy patch loops causing intermittent PoE brownouts on Floor 14 VoIP phones.',
        'Installed new UniFi Pro 48 PoE with dual 10G fiber uplinks, dressed all 48 Cat6A drops, and verified PoE budget.',
        'All 48 ports passed Fluke link validation. Client IT manager verified VoIP registration.',
        JSON.stringify([
          {
            id: 'p1',
            phase: 'before',
            url: '/src/assets/images/rack_before_cabling_1797359002530.jpg',
            caption: 'Pre-work MDF rack tangled patch cabling',
            timestamp: isoOffset(-355),
          },
          {
            id: 'p2',
            phase: 'after',
            url: '/src/assets/images/rack_after_cabling_1797359003532.jpg',
            caption: 'Post-work dressed rack with labeled patch panels',
            timestamp: isoOffset(-170),
          },
        ]),
        'Brenda Mutua',
        isoOffset(-162),
        3.0,
        isoOffset(-400),
        isoOffset(-160),
      ).lastInsertRowid,
    );
    insertJcPart.run(jc1, st2, 3, 'Issued', 'Batch B-2026-09', 215, isoOffset(-300));
    insertTimeline.run(t1, 'Marcus Kiprop', 'Dispatcher', 'TICKET_CREATED', 'Ticket created and assigned to Sarah Jenkins.', isoOffset(-420));
    insertTimeline.run(t1, 'Sarah Jenkins', 'Technician', 'JOBCARD_STARTED', 'Technician checked in at Apex Tower Floor 14.', isoOffset(-355));
    insertTimeline.run(t1, 'Sarah Jenkins', 'Technician', 'TICKET_COMPLETED', 'Jobcard completed and signed off by Brenda Mutua.', isoOffset(-160));
    insertNotif.run(t1, 'b.mutua@apexfintower.com', 'Brenda Mutua', 'TICKET_CREATED', '[TKT-2026-041] Jobcard Scheduled — Floor 14 MDF Rack Cutover', 'Jobcard JC-2026-001 scheduled for Sarah Jenkins.', 'ServerMail', 'Delivered', null, isoOffset(-419));
    insertNotif.run(t1, 'b.mutua@apexfintower.com', 'Brenda Mutua', 'TICKET_COMPLETED', '[TKT-2026-041] Completed — Floor 14 MDF Rack Cutover', 'Work completed and signed off by Brenda Mutua. 3.0 hrs logged.', 'ServerMail', 'Delivered', null, isoOffset(-159));

    // Ticket 2: En Route / In Progress (Approaching SLA Cutoff in ~42 mins!)
    const t2 = Number(
      insertTicket.run(
        'TKT-2026-042',
        c1,
        s1,
        a1,
        amc1,
        'Core Switch VLAN Trunk Packet Loss on Floor 2',
        'Warehouse dispatch terminals reporting intermittent dropouts on VLAN 20 trunk port.',
        'Support',
        'Critical',
        'En Route / In Progress',
        tech1Id,
        isoOffset(42),
        1,
        0,
        'Grace Wanjiku',
        isoOffset(-80),
        isoOffset(-15),
        null,
      ).lastInsertRowid,
    );
    const jc2 = Number(
      insertJobcard.run(
        'JC-2026-002',
        t2,
        tech1Id,
        isoOffset(-30),
        isoOffset(35),
        isoOffset(42),
        'En Route / In Progress',
        JSON.stringify([
          { id: 'c1', label: 'Inspect SFP+ fiber module Rx/Tx optical power', done: true },
          { id: 'c2', label: 'Test spare UniFi Pro 48 PoE failover unit', done: false },
          { id: 'c3', label: 'Confirm dispatch terminals reconnect cleanly', done: false },
        ]),
        'High CRC errors observed on SFP+ uplink port 49.',
        'On-site diagnostics underway in MDF room.',
        'Carrying reserved replacement UniFi Pro 48 PoE switch in van.',
        JSON.stringify([]),
        null,
        null,
        0.5,
        isoOffset(-75),
        isoOffset(-15),
      ).lastInsertRowid,
    );
    insertJcPart.run(jc2, st1, 1, 'Reserved', 'UBNT-48P-992110', 1095, isoOffset(-70));
    insertTimeline.run(t2, 'Grace Wanjiku', 'Client', 'TICKET_CREATED', 'Critical AMC ticket submitted via Client Portal.', isoOffset(-80));
    insertTimeline.run(t2, 'Marcus Kiprop', 'Dispatcher', 'JOBCARD_SCHEDULED', 'Dispatched Sarah Jenkins with 2-hour Gold SLA cutoff.', isoOffset(-75));
    insertTimeline.run(t2, 'Sarah Jenkins', 'Technician', 'STATUS_UPDATED', 'Status changed to En Route / In Progress. Arrived on site.', isoOffset(-25));
    insertNotif.run(t2, 'it-ops@meridianlogistics.co.ke', 'Grace Wanjiku', 'TICKET_CREATED', '[TKT-2026-042] Critical Ticket Logged — Gold 24/7 SLA', 'Sarah Jenkins assigned. Cutoff deadline in 2 hours.', 'ServerMail', 'Delivered', null, isoOffset(-79));
    insertNotif.run(t2, 'it-ops@meridianlogistics.co.ke', 'Grace Wanjiku', 'SLA_CUTOFF_WARNING', '[TKT-2026-042] SLA Cutoff Approaching (< 60 mins remaining)', 'Technician is actively diagnosing in MDF room.', 'ServerMail', 'Delivered', null, isoOffset(-14));

    // Ticket 3: Past SLA Cutoff (Overdue Emergency)
    const t3 = Number(
      insertTicket.run(
        'TKT-2026-043',
        c1,
        s2,
        a2,
        amc1,
        'Cold Chain Bay 4 NVR Channel Drop & Camera Offline',
        '4 loading bay Hikvision cameras lost PoE feed after forklift bay maintenance.',
        'Emergency',
        'Critical',
        'Assigned',
        tech2Id,
        isoOffset(-35),
        1,
        1,
        'Marcus Kiprop',
        isoOffset(-155),
        isoOffset(-10),
        null,
      ).lastInsertRowid,
    );
    const jc3 = Number(
      insertJobcard.run(
        'JC-2026-003',
        t3,
        tech2Id,
        isoOffset(-90),
        isoOffset(-40),
        isoOffset(-35),
        'Scheduled',
        JSON.stringify([
          { id: 'c1', label: 'Inspect outdoor PoE conduit & junction box', done: false },
          { id: 'c2', label: 'Replace damaged dome cameras if water ingress detected', done: false },
          { id: 'c3', label: 'Verify NVR recording retention across channels 9-12', done: false },
        ]),
        '',
        '',
        'Parts reserved; technician delayed at Mombasa Rd security clearance.',
        JSON.stringify([
          {
            id: 'p3',
            phase: 'before',
            url: '/src/assets/images/cctv_nvr_install_1797359004259.jpg',
            caption: 'Baseline ceiling dome mount specification for bay 4',
            timestamp: isoOffset(-120),
          },
        ]),
        null,
        null,
        0,
        isoOffset(-150),
        isoOffset(-10),
      ).lastInsertRowid,
    );
    insertJcPart.run(jc3, st3, 2, 'Reserved', 'HKV-4M-3011..12', 148, isoOffset(-140));
    insertTimeline.run(t3, 'Marcus Kiprop', 'Dispatcher', 'TICKET_CREATED', 'Emergency ticket created for Cold Chain Warehouse.', isoOffset(-155));
    insertTimeline.run(t3, 'FieldGrid SLA Monitor', 'System', 'SLA_CUTOFF_BREACH', 'SLA cutoff deadline passed. Escalation alert sent to Dispatcher & Client.', isoOffset(-34));
    insertNotif.run(t3, 'dispatch@fieldgrid.io', 'Marcus Kiprop', 'SLA_CUTOFF_BREACH', '[OVERDUE TKT-2026-043] SLA Cutoff Breached at Meridian Warehouse', 'Ticket TKT-2026-043 passed its cutoff deadline.', 'ServerMail', 'Delivered', null, isoOffset(-34));

    // Ticket 4: Awaiting Parts / On Hold
    const t4 = Number(
      insertTicket.run(
        'TKT-2026-044',
        c2,
        s3,
        a3,
        null,
        'EMR Server Rack UPS Battery Pack Replacement',
        'APC Smart-UPS reporting Replace Battery LED warning during weekly self-test.',
        'Maintenance',
        'High',
        'Awaiting Parts / On Hold',
        tech1Id,
        isoOffset(320),
        0,
        0,
        'Dr. Samuel Ochieng',
        isoOffset(-310),
        isoOffset(-90),
        null,
      ).lastInsertRowid,
    );
    const jc4 = Number(
      insertJobcard.run(
        'JC-2026-004',
        t4,
        tech1Id,
        isoOffset(120),
        isoOffset(240),
        isoOffset(320),
        'Awaiting Parts / On Hold',
        JSON.stringify([
          { id: 'c1', label: 'Confirm UPS bypass load stability before swap', done: true },
          { id: 'c2', label: 'Install new APC RBC152 cartridge', done: false },
          { id: 'c3', label: 'Run runtime calibration & clear fault alarm', done: false },
        ]),
        'Internal cells swelling; voltage drops to 41V under 40% load.',
        'Placed on hold awaiting final RBC152 courier transfer from warehouse.',
        'Stock item reserved (1x APC RBC152).',
        JSON.stringify([]),
        null,
        null,
        1.0,
        isoOffset(-290),
        isoOffset(-90),
      ).lastInsertRowid,
    );
    insertJcPart.run(jc4, st4, 1, 'Reserved', 'APC-RBC-4410', 245, isoOffset(-280));
    insertTimeline.run(t4, 'Sarah Jenkins', 'Technician', 'STATUS_UPDATED', 'Placed on hold: Awaiting Parts (APC RBC152 reserved).', isoOffset(-90));
    insertNotif.run(t4, 'facilities@savannahclinic.org', 'Dr. Samuel Ochieng', 'JOBCARD_PROGRESS', '[TKT-2026-044] Status Update — Awaiting Parts', 'Replacement battery cartridge reserved; installation window scheduled.', 'ServerMail', 'Delivered', null, isoOffset(-89));

    // Ticket 5: New unassigned ticket
    const t5 = Number(
      insertTicket.run(
        'TKT-2026-045',
        c2,
        s3,
        a5,
        null,
        'Pharmacy Biometric Reader Time-Sync Drift',
        'ZKTeco SpeedFace terminal failing to push evening shift logs to attendance server.',
        'Support',
        'Medium',
        'New',
        null,
        isoOffset(480),
        0,
        0,
        'Dr. Samuel Ochieng',
        isoOffset(-20),
        isoOffset(-20),
        null,
      ).lastInsertRowid,
    );
    insertTimeline.run(t5, 'Dr. Samuel Ochieng', 'Client', 'TICKET_CREATED', 'New support ticket logged; awaiting dispatcher assignment.', isoOffset(-20));
    insertNotif.run(t5, 'facilities@savannahclinic.org', 'Dr. Samuel Ochieng', 'TICKET_CREATED', '[TKT-2026-045] Ticket Received — Biometric Reader Time-Sync Drift', 'Your ticket has been logged with an 8-hour SLA cutoff.', 'ServerMail', 'Delivered', null, isoOffset(-19));
  });
}
