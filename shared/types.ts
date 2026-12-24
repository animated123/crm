export type UserRole = 'Admin' | 'Dispatcher' | 'Technician' | 'Client';

export interface UserAccount {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  phone: string;
  specialty: string;
  avatar_url: string | null;
  client_id: number | null;
  client_name?: string | null;
  auth_provider?: 'local' | 'google' | 'hybrid';
  firebase_uid?: string | null;
  active: number;
  failed_login_attempts?: number;
  locked_until?: string | null;
  is_super_admin?: boolean;
  created_at: string;
}

export interface AppSettingsRecord {
  company_name: string;
  support_portal_title: string;
  default_currency: 'USD' | 'KES' | 'EUR' | 'GBP';
  default_tax_rate: number;
  default_sla_hours: number;
  inbound_provider: 'resend' | 'imap_fallback';
  helpdesk_email: string;
  resend_from_email: string;
  billing_from_email: string;
  notifications_from_email: string;
  resend_receiving_domain: string;
  auto_reply_enabled: boolean;
  reopen_closed_on_reply: boolean;
  google_auth_enabled: boolean;
  google_auto_create_users: boolean;
  google_auto_provision_role: 'Client' | 'Technician' | 'Dispatcher';
  google_allowed_domains: string;
  company_legal_name: string;
  company_address_line1: string;
  company_address_line2: string;
  company_vat_number: string;
  company_email: string;
  company_phone: string;
  bank_account_name: string;
  bank_account_number: string;
  bank_swift_code: string;
  bank_name: string;
  bank_branch: string;
  invoice_logo_storage_key: string;
  auto_send_payment_receipts: boolean;
  updated_at: string;
}

export interface BillingProfile {
  company_legal_name: string;
  company_address_line1: string;
  company_address_line2: string;
  company_vat_number: string;
  company_email: string;
  company_phone: string;
  bank_account_name: string;
  bank_account_number: string;
  bank_swift_code: string;
  bank_name: string;
  bank_branch: string;
  invoice_logo_url: string;
  auto_send_payment_receipts: boolean;
}

export interface SettingsRuntimeStatus {
  firebase_configured: boolean;
  firebase_project_id: string;
  firebase_auth_domain: string;
  resend_api_configured: boolean;
  resend_webhook_configured: boolean;
  resend_webhook_url: string;
  paystack_configured: boolean;
  paystack_mode: 'live' | 'test' | 'unconfigured';
  paystack_webhook_url: string;
  apdf_configured: boolean;
}

export interface ExternalServiceEntry {
  id: string;
  provider: string;
  service_name: string;
  category: string;
  configured: boolean;
  status_label: string;
  detail: string;
  env_keys: string[];
  config_tab?: 'firebase' | 'resend' | 'paystack' | 'general';
}

export interface PaystackConfigStatus {
  configured: boolean;
  mode: 'live' | 'test' | 'unconfigured';
  currency: 'USD' | 'KES' | 'EUR' | 'GBP';
  webhook_url: string;
  supported_channels: Array<'card' | 'mobile_money' | 'bank' | 'bank_transfer'>;
}

export interface PaystackTransactionRecord {
  id: number;
  reference: string;
  provider: string;
  invoice_id: number;
  invoice_number?: string;
  client_id: number;
  client_name?: string;
  amount: number;
  currency: string;
  channel: string;
  customer_email: string;
  access_code: string;
  authorization_url: string;
  status: 'Pending' | 'Success' | 'Failed' | 'Abandoned';
  gateway_response: string;
  paid_at: string | null;
  payment_id: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export type EmailTemplateKey =
  | 'ticket_logged'
  | 'ticket_assigned'
  | 'ticket_closed'
  | 'ticket_agent_reply'
  | 'campaign';

export interface EmailTemplateRecord {
  template_key: EmailTemplateKey;
  name: string;
  description: string;
  subject_template: string;
  html_template: string;
  updated_by: string;
  updated_at: string;
}

export type CampaignAudienceFilter = 'all' | 'Corporate' | 'Individual' | 'selected';

export interface EmailCampaignRecipientRecord {
  id: number;
  campaign_id: number;
  client_id: number | null;
  client_name: string;
  recipient_email: string;
  delivery_status: 'Delivered' | 'Queued' | 'Simulated' | 'Failed';
  provider: string;
  error_message: string | null;
  sent_at: string;
}

export interface EmailCampaignRecord {
  id: number;
  campaign_code: string;
  title: string;
  subject: string;
  body_text: string;
  html_override: string;
  cta_label: string;
  cta_url: string;
  audience_filter: CampaignAudienceFilter;
  recipient_client_ids: number[];
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  status: 'Sent' | 'Partial' | 'Failed';
  created_by: string;
  created_at: string;
  recipients?: EmailCampaignRecipientRecord[];
}

export interface ClientRecord {
  id: number;
  client_code: string;
  type: 'Corporate' | 'Individual';
  name: string;
  contact_person: string;
  email: string;
  phone: string;
  tax_id: string;
  billing_address: string;
  payment_terms: string;
  notes: string;
  created_at: string;
  site_count?: number;
  asset_count?: number;
  open_ticket_count?: number;
}

export interface SiteRecord {
  id: number;
  client_id: number;
  client_name?: string;
  name: string;
  branch_code: string;
  address: string;
  city: string;
  site_contact: string;
  site_phone: string;
  access_notes: string;
  created_at: string;
  asset_count?: number;
}

export interface AssetRecord {
  id: number;
  site_id: number;
  client_id: number;
  site_name?: string;
  client_name?: string;
  name: string;
  category:
    | 'Networking'
    | 'Security / CCTV'
    | 'Server & Storage'
    | 'Power & UPS'
    | 'VoIP & Telephony'
    | 'Access Control';
  brand_model: string;
  serial_number: string;
  mac_address: string;
  ip_address: string;
  install_date: string;
  warranty_expiry: string;
  status: 'Active' | 'Maintenance' | 'Decommissioned';
  notes: string;
  created_at: string;
}

export interface AmcContractRecord {
  id: number;
  contract_number: string;
  client_id: number;
  site_id: number | null;
  client_name?: string;
  site_name?: string | null;
  title: string;
  tier: 'Gold 24/7' | 'Silver Business' | 'Preventive Quarterly';
  start_date: string;
  end_date: string;
  included_hours: number;
  used_hours: number;
  included_visits: number;
  used_visits: number;
  annual_fee: number;
  status: 'Active' | 'Expiring Soon' | 'Expired' | 'Renewed';
  notes: string;
  created_at: string;
}

export interface StockItemRecord {
  id: number;
  sku: string;
  name: string;
  category: string;
  unit: string;
  unit_cost: number;
  selling_price: number;
  qty_on_hand: number;
  qty_reserved: number;
  reorder_level: number;
  serial_tracked: number;
  supplier_name: string;
  location_bin: string;
  created_at: string;
}

export interface StockMovementRecord {
  id: number;
  stock_item_id: number;
  sku?: string;
  item_name?: string;
  movement_type: 'Stock In' | 'Reserved' | 'Issued' | 'Returned' | 'Adjustment';
  quantity: number;
  reference_type: 'PO' | 'Jobcard' | 'Invoice' | 'Manual';
  reference_id: string;
  serial_batch_notes: string;
  performed_by: string;
  notes: string;
  created_at: string;
}

export interface RestockDraftRecord {
  id: number;
  draft_number: string;
  supplier_name: string;
  status: 'Draft' | 'Ordered' | 'Received';
  items: Array<{
    stock_item_id: number;
    sku: string;
    name: string;
    current_qty: number;
    reorder_level: number;
    suggested_qty: number;
    unit_cost: number;
  }>;
  total_estimated_cost: number;
  created_by: string;
  created_at: string;
}

export interface CommercialLineItem {
  id?: number;
  stock_item_id: number | null;
  item_type: 'Stock' | 'Service';
  description: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export type QuoteStatus = 'Draft' | 'Sent' | 'Approved' | 'Declined' | 'Converted';

export interface QuoteRecord {
  id: number;
  quote_number: string;
  client_id: number;
  site_id: number;
  client_name?: string;
  site_name?: string;
  title: string;
  status: QuoteStatus;
  discount_amount: number;
  tax_rate: number;
  subtotal: number;
  tax_amount: number;
  total_amount: number;
  payment_terms: string;
  valid_until: string;
  notes: string;
  converted_invoice_id: number | null;
  created_by: string;
  created_at: string;
  items?: CommercialLineItem[];
}

export type InvoiceStatus = 'Draft' | 'Sent' | 'Partially Paid' | 'Paid' | 'Overdue';

export interface InvoiceRecord {
  id: number;
  invoice_number: string;
  quote_id: number | null;
  ticket_id: number | null;
  client_id: number;
  site_id: number;
  client_name?: string;
  client_email?: string;
  client_tax_id?: string;
  client_billing_address?: string;
  site_name?: string;
  title: string;
  status: InvoiceStatus;
  discount_amount: number;
  tax_rate: number;
  subtotal: number;
  tax_amount: number;
  total_amount: number;
  amount_paid: number;
  balance_due: number;
  payment_terms: string;
  due_date: string;
  notes: string;
  created_by: string;
  created_at: string;
  items?: CommercialLineItem[];
  payments?: PaymentRecord[];
}

export interface PaymentRecord {
  id: number;
  receipt_number: string;
  invoice_id: number;
  invoice_number?: string;
  client_id: number;
  client_name?: string;
  method: 'Bank Transfer' | 'Mobile Money' | 'Card Gateway' | 'Cash';
  reference: string;
  amount: number;
  payment_date: string;
  status: 'Completed' | 'Pending' | 'Failed';
  notes: string;
  recorded_by: string;
  created_at: string;
}

export type TicketPriority = 'Low' | 'Medium' | 'High' | 'Critical';
export type TicketStatus =
  | 'New'
  | 'Assigned'
  | 'En Route / In Progress'
  | 'Awaiting Parts / On Hold'
  | 'Completed'
  | 'Closed';

export interface TicketRecord {
  id: number;
  ticket_number: string;
  ticket_code?: string;
  requester_email?: string;
  external_message_id?: string | null;
  reply_to_address?: string;
  client_id: number;
  site_id: number;
  asset_id: number | null;
  amc_contract_id: number | null;
  client_name?: string;
  client_email?: string;
  site_name?: string;
  site_address?: string;
  asset_name?: string | null;
  asset_serial?: string | null;
  title: string;
  description: string;
  category: 'Support' | 'Installation' | 'Maintenance' | 'Emergency';
  priority: TicketPriority;
  status: TicketStatus;
  assigned_tech_id: number | null;
  assigned_tech_name?: string | null;
  sla_cutoff_at: string;
  sla_warning_sent: number;
  sla_breach_sent: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  jobcard_id?: number | null;
  jobcard_number?: string | null;
  is_overdue?: boolean;
}

export interface JobcardChecklistItem {
  id: string;
  label: string;
  done: boolean;
}

export interface JobcardPhotoItem {
  id: string;
  phase: 'before' | 'after';
  url: string;
  caption: string;
  timestamp: string;
}

export interface JobcardPartRecord {
  id: number;
  jobcard_id: number;
  stock_item_id: number;
  sku?: string;
  item_name?: string;
  unit?: string;
  quantity: number;
  status: 'Reserved' | 'Issued' | 'Returned';
  serial_numbers: string;
  unit_price: number;
  created_at: string;
}

export interface JobcardRecord {
  id: number;
  jobcard_number: string;
  ticket_id: number;
  ticket_number?: string;
  ticket_title?: string;
  ticket_priority?: TicketPriority;
  client_id?: number;
  client_name?: string;
  site_name?: string;
  site_address?: string;
  asset_name?: string | null;
  technician_id: number | null;
  technician_name?: string | null;
  scheduled_start: string;
  scheduled_end: string;
  cutoff_at: string;
  status:
    | 'Scheduled'
    | 'En Route / In Progress'
    | 'Awaiting Parts / On Hold'
    | 'Completed'
    | 'Closed';
  checklist: JobcardChecklistItem[];
  diagnosis: string;
  work_summary: string;
  technician_notes: string;
  photos: JobcardPhotoItem[];
  client_signoff_name: string | null;
  client_signoff_at: string | null;
  client_signature_data?: string | null;
  hours_logged: number;
  created_at: string;
  updated_at: string;
  parts?: JobcardPartRecord[];
}

export interface TicketTimelineRecord {
  id: number;
  ticket_id: number;
  actor_name: string;
  actor_role: string;
  event_type: string;
  summary: string;
  created_at: string;
}

export interface TicketMessageAttachment {
  name: string;
  contentType?: string;
  size?: number;
  url?: string;
  storage_key?: string;
}

export interface TicketMessageRecord {
  id: number;
  ticket_id: number;
  direction: 'inbound' | 'outbound' | 'internal_note';
  is_internal: number;
  sender_email: string;
  sender_name: string;
  subject: string;
  body_text: string;
  stripped_reply_text: string;
  message_id_header: string;
  in_reply_to_header: string;
  attachments: TicketMessageAttachment[];
  created_at: string;
}

export interface NotificationLogRecord {
  id: number;
  ticket_id: number | null;
  ticket_number?: string | null;
  recipient_email: string;
  recipient_name: string;
  event_type: string;
  subject: string;
  body_preview: string;
  provider: string;
  delivery_status: 'Delivered' | 'Queued' | 'Simulated' | 'Failed';
  error_message: string | null;
  created_at: string;
}

export interface DashboardSummary {
  open_tickets: number;
  overdue_tickets: number;
  approaching_cutoff: number;
  active_jobcards: number;
  low_stock_count: number;
  outstanding_balance: number;
  monthly_collected: number;
  expiring_amcs: number;
  total_tickets?: number;
  total_clients?: number;
  total_projects?: number;
  total_project_budget?: number;
  total_project_actual_cost?: number;
  total_inventory_cost_value?: number;
  ticket_stages?: Array<{ stage: string; count: number }>;
  invoice_breakdown?: Array<{ status: string; amount: number; count: number }>;
  project_comparison?: Array<{
    project_code: string;
    title: string;
    budget_amount: number;
    actual_cost: number;
    contract_value: number;
    status: string;
  }>;
  inventory_categories?: Array<{
    category: string;
    sku_count: number;
    stock_value: number;
    low_stock_count: number;
  }>;
  profit_summary?: {
    period_label: string;
    paid_in: number;
    project_expenses: number;
    office_expenses: number;
    total_expenses: number;
    net_profit: number;
    profit_margin_pct: number;
  };
}

export interface RealtimeEventPayload {
  event: string;
  data: Record<string, unknown>;
  timestamp: string;
}

export interface InboundEmailRecord {
  id: number;
  message_id: string;
  from_email: string;
  from_name: string;
  to_email: string;
  subject: string;
  body_text: string;
  matched_client_id: number | null;
  matched_client_name?: string | null;
  ticket_id: number | null;
  ticket_number?: string | null;
  action_taken: 'Ticket Created' | 'Reply Appended' | 'Duplicate Ignored' | 'Rejected';
  source_channel: 'IMAP' | 'Webhook' | 'Resend Receiving' | 'Test Simulator';
  created_at: string;
}

export interface InboundEmailConfigStatus {
  helpdesk_email: string;
  receiving_domain: string;
  imap_configured: boolean;
  webhook_secret_configured: boolean;
  webhook_url: string;
  resend_api_configured: boolean;
  resend_webhook_configured: boolean;
  resend_webhook_url: string;
  last_polled_at: string | null;
  last_poll_error: string | null;
}

export type ProjectCategory =
  | 'Infrastructure'
  | 'Security / CCTV'
  | 'Networking'
  | 'Fiber & Cabling'
  | 'Power & UPS'
  | 'Managed Rollout';

export type ProjectStatus = 'Planning' | 'In Progress' | 'On Hold' | 'Completed' | 'Cancelled';

export type ProjectCostCategory =
  | 'Hardware & Materials'
  | 'Field Labor'
  | 'Subcontractor'
  | 'Travel & Logistics'
  | 'Software & Licensing'
  | 'Misc / Contingency';

export type ProjectCostApprovalStatus = 'Approved' | 'Pending' | 'Reimbursed';

export interface ProjectCostEntryRecord {
  id: number;
  project_id: number;
  cost_category: ProjectCostCategory;
  description: string;
  vendor_or_payee: string;
  stock_item_id: number | null;
  stock_sku?: string | null;
  stock_item_name?: string | null;
  quantity: number;
  unit_cost: number;
  total_cost: number;
  billable: number;
  incurred_date: string;
  receipt_reference: string;
  approval_status: ProjectCostApprovalStatus;
  logged_by: string;
  created_at: string;
}

export interface ProjectBudgetItemRecord {
  id: number;
  project_id: number;
  cost_category: ProjectCostCategory;
  description: string;
  planned_quantity: number;
  planned_unit_cost: number;
  planned_total: number;
  notes: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectRecord {
  id: number;
  project_code: string;
  client_id: number;
  site_id: number;
  quote_id: number | null;
  invoice_id: number | null;
  project_manager_id: number | null;
  client_name?: string;
  site_name?: string;
  quote_number?: string | null;
  invoice_number?: string | null;
  project_manager_name?: string | null;
  title: string;
  description: string;
  category: ProjectCategory;
  status: ProjectStatus;
  start_date: string;
  target_end_date: string;
  budget_amount: number;
  contract_value: number;
  notes: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  actual_cost?: number;
  billable_cost?: number;
  non_billable_cost?: number;
  planned_budget_total?: number;
  entry_count?: number;
  budget_remaining?: number;
  budget_utilization_pct?: number;
  gross_margin_amount?: number;
  gross_margin_pct?: number;
  cost_breakdown?: Array<{
    category: ProjectCostCategory;
    amount: number;
  }>;
  planned_vs_actual_breakdown?: Array<{
    category: ProjectCostCategory;
    planned: number;
    actual: number;
    variance: number;
    utilization_pct: number;
  }>;
  costs?: ProjectCostEntryRecord[];
  budget_items?: ProjectBudgetItemRecord[];
}

export type CompanyExpenseCategory =
  | 'Office Supplies & Books'
  | 'Rent & Utilities'
  | 'Software & Subscriptions'
  | 'Equipment & Tools'
  | 'Travel & Fuel'
  | 'Salaries & Allowances'
  | 'Marketing & Sales'
  | 'Repairs & Maintenance'
  | 'Misc Operating';

export type ExpensePaymentMethod = 'M-Pesa' | 'Bank Transfer' | 'Cash' | 'Card';

export interface CompanyExpenseRecord {
  id: number;
  expense_code: string;
  category: CompanyExpenseCategory;
  description: string;
  vendor_or_payee: string;
  quantity: number;
  unit_cost: number;
  total_amount: number;
  payment_method: ExpensePaymentMethod;
  receipt_reference: string;
  incurred_date: string;
  project_id: number | null;
  project_code?: string | null;
  project_title?: string | null;
  receipt_storage_key?: string;
  receipt_filename?: string;
  receipt_content_type?: string;
  notes: string;
  logged_by: string;
  created_at: string;
  updated_at: string;
}

export interface UnifiedExpenseItem {
  uid: string;
  source: 'office' | 'project';
  source_id: number;
  code: string;
  category: string;
  description: string;
  vendor_or_payee: string;
  quantity: number;
  unit_cost: number;
  total_amount: number;
  payment_method: string;
  receipt_reference: string;
  receipt_storage_key?: string;
  receipt_filename?: string;
  receipt_content_type?: string;
  incurred_date: string;
  project_id: number | null;
  project_code: string | null;
  project_title: string | null;
  approval_status?: string;
  notes: string;
  logged_by: string;
  created_at: string;
}

export interface ProjectProfitSummaryRow {
  project_id: number;
  project_code: string;
  title: string;
  client_name: string;
  status: ProjectStatus;
  contract_value: number;
  invoiced_amount: number;
  paid_in_total: number;
  paid_in_period: number;
  balance_due: number;
  project_expenses_total: number;
  project_expenses_period: number;
  net_profit_total: number;
  net_profit_period: number;
  invoice_number: string | null;
}

export interface PeriodProfitRow {
  period_key: string;
  period_label: string;
  paid_in: number;
  project_expenses: number;
  office_expenses: number;
  total_expenses: number;
  net_profit: number;
}

export interface ExpenseManagerOverview {
  range: {
    preset: 'week' | 'month' | 'last_month' | 'quarter' | 'year' | 'all' | 'custom';
    start_date: string | null;
    end_date: string | null;
  };
  totals: {
    paid_in: number;
    invoiced_total: number;
    project_expenses: number;
    office_expenses: number;
    total_expenses: number;
    net_profit: number;
    profit_margin_pct: number;
  };
  project_rows: ProjectProfitSummaryRow[];
  monthly_breakdown: PeriodProfitRow[];
  weekly_breakdown: PeriodProfitRow[];
  category_totals: Array<{ category: string; source: 'office' | 'project' | 'mixed'; total: number }>;
  expenses: UnifiedExpenseItem[];
  office_expenses: CompanyExpenseRecord[];
}

export interface ClientStatementLine {
  id: string;
  date: string;
  type: 'invoice' | 'payment';
  reference: string;
  description: string;
  due_date?: string | null;
  status?: string;
  debit: number;
  credit: number;
  running_balance: number;
}

export interface ClientStatementData {
  client: {
    id: number;
    client_code: string;
    name: string;
    contact_person: string;
    email: string;
    phone: string;
    tax_id: string;
    billing_address: string;
    payment_terms: string;
  };
  range: {
    start_date: string | null;
    end_date: string | null;
  };
  opening_balance: number;
  totals: {
    total_invoiced: number;
    total_paid: number;
    balance_due: number;
    overdue_amount: number;
    unpaid_invoice_count: number;
    overdue_invoice_count: number;
  };
  lines: ClientStatementLine[];
  generated_at: string;
}

export interface AuditLogRecord {
  id: number;
  actor_id: number | null;
  actor_name: string;
  actor_email: string;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  entity_label: string;
  summary: string;
  metadata_json: string;
  ip_address: string;
  created_at: string;
}

export interface SupplierRecord {
  id: number;
  supplier_code: string;
  name: string;
  contact_person: string;
  email: string;
  phone: string;
  address: string;
  tax_id: string;
  payment_terms: string;
  lead_time_days: number;
  status: 'Active' | 'Inactive';
  notes: string;
  po_count?: number;
  created_at: string;
  updated_at: string;
}

export type PurchaseOrderStatus =
  | 'Draft'
  | 'Sent'
  | 'Partially Received'
  | 'Received'
  | 'Cancelled';

export interface PurchaseOrderItemRecord {
  id: number;
  po_id: number;
  stock_item_id: number | null;
  sku?: string;
  item_name?: string;
  unit?: string;
  description: string;
  qty_ordered: number;
  qty_received: number;
  unit_cost: number;
  line_total: number;
}

export interface GoodsReceivedNoteItemRecord {
  id: number;
  grn_id: number;
  po_item_id: number;
  stock_item_id: number | null;
  description?: string;
  qty_received: number;
  serial_numbers_json: string;
  notes: string;
}

export interface GoodsReceivedNoteRecord {
  id: number;
  grn_number: string;
  po_id: number;
  supplier_id: number | null;
  delivery_note_ref: string;
  received_date: string;
  received_by: string;
  notes: string;
  created_at: string;
  items?: GoodsReceivedNoteItemRecord[];
}

export interface PurchaseOrderRecord {
  id: number;
  po_number: string;
  supplier_id: number | null;
  supplier_name: string;
  supplier_email?: string;
  restock_draft_id: number | null;
  status: PurchaseOrderStatus;
  expected_date: string;
  subtotal: number;
  tax_rate: number;
  tax_amount: number;
  total_amount: number;
  notes: string;
  emailed_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  items: PurchaseOrderItemRecord[];
  grns: GoodsReceivedNoteRecord[];
}

export type StockSerialStatus =
  | 'In Stock'
  | 'Reserved'
  | 'Issued'
  | 'RMA / Defective'
  | 'Returned'
  | 'Decommissioned';

export interface StockSerialUnitRecord {
  id: number;
  stock_item_id: number;
  sku?: string;
  item_name?: string;
  category?: string;
  serial_number: string;
  mac_address: string;
  status: StockSerialStatus;
  supplier_id: number | null;
  supplier_name?: string | null;
  po_id: number | null;
  po_number?: string | null;
  grn_id: number | null;
  client_id: number | null;
  client_name?: string | null;
  site_id: number | null;
  site_name?: string | null;
  jobcard_id: number | null;
  jobcard_number?: string | null;
  warranty_expiry: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export type RmaStatus =
  | 'Logged'
  | 'Sent to Vendor'
  | 'Under Repair'
  | 'Replacement Issued'
  | 'Returned to Client'
  | 'Closed'
  | 'Rejected';

export interface RmaClaimRecord {
  id: number;
  rma_number: string;
  client_id: number | null;
  client_name?: string | null;
  site_id: number | null;
  site_name?: string | null;
  asset_id: number | null;
  asset_name?: string | null;
  stock_item_id: number | null;
  stock_sku?: string | null;
  stock_item_name?: string | null;
  stock_serial_unit_id: number | null;
  supplier_id: number | null;
  supplier_name?: string | null;
  vendor_rma_ref: string;
  serial_number: string;
  loaner_serial_number: string;
  loaner_stock_unit_id: number | null;
  warranty_status: 'Under Warranty' | 'Extended / AMC' | 'Out of Warranty' | 'Unknown';
  issue_description: string;
  status: RmaStatus;
  sent_date: string;
  expected_return_date: string;
  returned_date: string;
  resolution_notes: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export type TeamChannel = 'general' | 'shift-handover' | 'field-ops' | 'billing';

export interface TeamMessageRecord {
  id: number;
  channel: TeamChannel;
  author_id: number | null;
  author_name: string;
  author_role: string;
  body: string;
  ticket_id: number | null;
  ticket_number?: string | null;
  ticket_code?: string | null;
  mentions: Array<{ user_id: number; name: string }>;
  pinned: number;
  shift_label: string;
  created_at: string;
}

export interface TeamMentionRecord {
  id: number;
  mentioned_user_id: number;
  source_type: 'team_chat' | 'ticket_note';
  source_id: number;
  ticket_id: number | null;
  ticket_code?: string | null;
  channel: string;
  actor_name: string;
  excerpt: string;
  is_read: number;
  created_at: string;
}

export type DeliveryNoteStatus = 'Draft' | 'Dispatched' | 'Delivered' | 'Signed' | 'Cancelled';

export interface DeliveryNoteItemRecord {
  id: number;
  delivery_note_id: number;
  stock_item_id: number | null;
  description: string;
  serial_numbers: string;
  unit: string;
  qty_ordered: number;
  qty_delivered: number;
  notes: string;
}

export interface DeliveryNoteRecord {
  id: number;
  dnote_number: string;
  client_id: number;
  client_name?: string;
  site_id: number | null;
  site_name?: string | null;
  invoice_id: number | null;
  invoice_number?: string | null;
  quote_id: number | null;
  quote_number?: string | null;
  jobcard_id: number | null;
  jobcard_number?: string | null;
  status: DeliveryNoteStatus;
  delivery_date: string;
  dispatched_by: string;
  driver_name: string;
  vehicle_reg: string;
  recipient_name: string;
  recipient_phone: string;
  recipient_id_no: string;
  recipient_signature_data: string | null;
  signed_at: string | null;
  emailed_at: string | null;
  notes: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  items: DeliveryNoteItemRecord[];
}
