// Vercel serverless entry point. All /api/* traffic is rewritten here and
// handled by the same Express app that powers the standalone server.
import app from '../server/dist/index.js';

export default app;
