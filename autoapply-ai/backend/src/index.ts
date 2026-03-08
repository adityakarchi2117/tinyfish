import express from 'express';
import cors from 'cors';
import { config } from './config';
import { router } from './routes';
import { getActiveMode } from './runner';

const app = express();

app.use(cors());
app.use(express.json());
app.use(router);

const server = app.listen(config.port, () => {
  console.log(`
  ╔══════════════════════════════════════════╗
  ║         AutoApply AI — Backend           ║
  ║──────────────────────────────────────────║
  ║  Port:  ${String(config.port).padEnd(33)}║
  ║  Mode:  ${getActiveMode().padEnd(33)}║
  ║  Head:  ${(config.headless ? 'headless' : 'visible browser').padEnd(33)}║
  ╚══════════════════════════════════════════╝
  `);
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  ✖ Port ${config.port} is already in use. Kill the other process or change PORT in .env\n`);
  } else {
    console.error('\n  ✖ Server error:', err.message, '\n');
  }
  process.exit(1);
});
