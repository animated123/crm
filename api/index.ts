import { createExpressApp } from '../server/app.ts';

const app = createExpressApp({ mountRootApiFallback: true });

export default app;
