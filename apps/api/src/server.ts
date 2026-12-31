import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import express from 'express';
import { createApp } from './app';
import { centerFromToken } from './auth';

const port = Number(process.env.PORT || 4000);
const httpServer = createServer();
const io = new Server(httpServer, { cors: { origin: true, credentials: true } });
// Each signed-in socket joins its center's room, so updates never cross centers.
const { app } = createApp((event, payload, centerId) => io.to(`center:${centerId}`).emit(event, payload));
const webDist = resolve(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
if (existsSync(webDist)) {
  app.use(express.static(webDist, { extensions: ['html'] })); // /terms and /privacy serve their .html pages
  app.get('*', (_req, res) => res.sendFile(resolve(webDist, 'index.html')));
}
httpServer.on('request', app);
io.use((socket, next) => {
  const token = String(socket.handshake.auth.token || '');
  const centerId = centerFromToken(token);
  if (!centerId) return next(new Error('unauthorized'));
  socket.data.centerId = centerId;
  next();
});
io.on('connection', socket => {
  void socket.join(`center:${socket.data.centerId as string}`);
  socket.emit('sync:ready', { connectedAt: new Date().toISOString() });
});
httpServer.listen(port, () => console.log(`Child Care Compass API listening on http://localhost:${port}`));
