// Vercel Function: runs the whole Express API. vercel.json sends every /api/* request here.
// The import is the compiled server, produced by the build command before functions are bundled.
import { createApp } from '../server/dist/app.js';

export default createApp();
