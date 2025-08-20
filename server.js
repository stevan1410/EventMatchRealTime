// server.js
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';

const PORT  = parseInt(process.env.WS_PORT || process.env.HTTP_PORT || '3001', 10);
const HOST  = process.env.HOST || '0.0.0.0'; // ← CAMBIO 1: escuchar en todas las interfaces
const ALLOW_ORIGINS = (process.env.ALLOW_ORIGINS
  || 'http://10.20.1.132,http://localhost,http://127.0.0.1')
  .split(',')
  .map(s => s.trim());

const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin: ALLOW_ORIGINS, methods: ['GET','POST'], credentials: true }
});

app.use(express.json());

// Helpers de rooms
const roomUser = id   => `user:${String(id)}`;
const roomRole = role => `role:${String(role).toLowerCase()}`;

// ====== Logs útiles ======
function logConnections() {
  console.log(`[WS] sockets=${io.engine.clientsCount}`);
}

// ====== Leer userId/role desde auth o query (más tolerante) ======
function getHandshakeIds(hs) {                  // ← CAMBIO 2
  const userId =
    hs?.auth?.userId ?? hs?.query?.userId ??
    hs?.auth?.uid    ?? hs?.query?.uid    ??
    hs?.headers?.['x-user-id'] ?? null;

  const role =
    hs?.auth?.role ?? hs?.query?.role ?? hs?.headers?.['x-role'] ?? null;

  return { userId, role };
}

// ====== WS básico ======
io.on('connection', (socket) => {
  const { userId, role } = getHandshakeIds(socket.handshake);

  console.log('[WS] handshake:', {                 // ← CAMBIO 3: logs de depuración
    addr: socket.handshake.address,
    query: socket.handshake.query,
    auth:  socket.handshake.auth
  });

  // No desconectes si falta algo: deja entrar y loguea
  if (userId) socket.join(roomUser(userId));
  if (role)   socket.join(roomRole(role));

  console.log(`[WS] connected uid=${userId ?? 'anon'} role=${role ?? '-'} socket=${socket.id}`);
  logConnections();

  // 1) Ejecutivo crea OC -> notifica a Cartera
  socket.on('oc:create', (payload = {}, ack) => {
    const { ocId, creatorId } = payload || {};
    if (!ocId || !creatorId) return ack?.({ ok:false, error:'ocId y creatorId requeridos' });
    io.to(roomRole('cartera')).emit('notify:oc_created', { ...payload, ts: Date.now() });
    return ack?.({ ok:true });
  });

  // 2) Cartera cambia estado -> notifica solo al creador
  socket.on('oc:status:update', (payload = {}, ack) => {
    const { ocId, newStatus, creatorId } = payload || {};
    if (!ocId || !newStatus || !creatorId) return ack?.({ ok:false, error:'ocId, newStatus y creatorId requeridos' });
    io.to(roomUser(creatorId)).emit('notify:oc_status', { ...payload, ts: Date.now() });
    return ack?.({ ok:true });
  });

  socket.on('disconnect', (reason) => {
    console.log(`[WS] disconnected uid=${userId ?? 'anon'} role=${role ?? '-'} socket=${socket.id} reason=${reason}`);
    logConnections();
  });
});

// ====== Endpoint para que PHP emita ======
app.post('/emit', (req, res) => {
  const { event, payload, to = [] } = req.body || {};
  if (!event) return res.status(400).json({ ok:false, error:'event requerido' });

  if (Array.isArray(to) && to.length > 0) {
    const rooms = [...new Set(to.map(dst => {
      const s = String(dst);
      return s.startsWith('role:') ? s : roomUser(s);
    }))];
    io.to(rooms).emit(event, payload);
    console.log(`[EMIT] event=${event} rooms=${JSON.stringify(rooms)} payloadKeys=${Object.keys(payload||{})}`);
  } else {
    io.emit(event, payload);
    console.log(`[EMIT] event=${event} broadcastAll payloadKeys=${Object.keys(payload||{})}`);
  }
  return res.json({ ok:true });
});

// ====== Salud ======
app.get('/health', (_req, res) => {
  res.json({ ok:true, time:new Date().toISOString(), sockets: io.engine.clientsCount });
});

httpServer.listen(PORT, HOST, () => {
  console.log(`WS up on http://${HOST}:${PORT}`);
});
