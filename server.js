const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();

function generateCode() {
  return "MAFIA-" + Math.floor(100 + Math.random() * 900);
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function publicRoomState(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    round: room.round,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      alive: p.alive,
      silenced: p.silenced,
      mayorRevealed: p.mayorRevealed,
      roleId: !p.alive || p.mayorRevealed || room.phase === "gameover" ? p.roleId : null
    }))
  };
}

io.on("connection", (socket) => {
  socket.on("create-room", ({ playerName }) => {
    const code = generateCode();
    const room = {
      code,
      hostId: socket.id,
      phase: "lobby",
      round: 1,
      players: [{ id: socket.id, name: playerName || "المضيف", alive: true, silenced: false, mayorRevealed: false, roleId: null }],
      nightActions: { mafiaTarget: null, silenceTarget: null, docTarget: null, vigTarget: null, lastSilenced: null },
      votes: {}
    };
    rooms.set(code, room);
    socket.join(code);
    socket.emit("room-joined", { code, state: publicRoomState(room) });
  });

  socket.on("join-room", ({ code, playerName }) => {
    const room = rooms.get((code || "").toUpperCase());
    if (!room) return socket.emit("error-msg", "الغرفة غير موجودة.");
    if (room.phase !== "lobby") return socket.emit("error-msg", "اللعبة بدأت بالفعل.");
    if (room.players.length >= 12) return socket.emit("error-msg", "الغرفة ممتلئة (12 لاعباً).");

    room.players.push({ id: socket.id, name: playerName || "لاعب", alive: true, silenced: false, mayorRevealed: false, roleId: null });
    socket.join(room.code);
    io.to(room.code).emit("room-updated", publicRoomState(room));
    socket.emit("room-joined", { code: room.code, state: publicRoomState(room) });
  });

  socket.on("start-game", ({ code, roleList }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    if (roleList.length !== room.players.length) return socket.emit("error-msg", "عدد الكروت يجب أن يساوي عدد اللاعبين.");

    const shuffled = shuffle(roleList);
    room.phase = "night";
    room.round = 1;
    room.players.forEach((p, idx) => {
      p.roleId = shuffled[idx];
      p.alive = true;
      p.silenced = false;
      p.mayorRevealed = false;
      io.to(p.id).emit("secret-role", { roleId: p.roleId });
    });
    io.to(code).emit("room-updated", publicRoomState(room));
  });

  socket.on("night-action", ({ code, actionType, targetId }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== "night") return;
    if (actionType === "mafia") room.nightActions.mafiaTarget = targetId;
    if (actionType === "silencer" && targetId !== room.nightActions.lastSilenced) {
      room.nightActions.silenceTarget = targetId;
      room.nightActions.lastSilenced = targetId;
    }
    if (actionType === "doctor") room.nightActions.docTarget = targetId;
    if (actionType === "vigilante") room.nightActions.vigTarget = targetId;
  });

  socket.on("advance-phase", ({ code, nextPhase }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    room.phase = nextPhase;
    if (nextPhase === "day") {
      const { mafiaTarget, docTarget, silenceTarget } = room.nightActions;
      room.players.forEach((p) => (p.silenced = false));
      if (mafiaTarget && mafiaTarget !== docTarget) {
        const v = room.players.find((p) => p.id === mafiaTarget);
        if (v) v.alive = false;
      }
      if (silenceTarget) {
        const s = room.players.find((p) => p.id === silenceTarget);
        if (s && s.alive) s.silenced = true;
      }
      room.nightActions.mafiaTarget = null;
      room.nightActions.docTarget = null;
      room.nightActions.silenceTarget = null;
    }
    io.to(code).emit("room-updated", publicRoomState(room));
  });

  socket.on("table-chat", ({ code, text }) => {
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.find((x) => x.id === socket.id);
    if (!p || !p.alive || p.silenced) return;
    io.to(code).emit("table-chat", { sender: p.name, text });
  });

  // WebRTC Voice Signaling for Mic
  socket.on("webrtc-signal", ({ to, signal }) => {
    io.to(to).emit("webrtc-signal", { from: socket.id, signal });
  });

  socket.on("disconnect", () => {
    for (const [code, room] of rooms.entries()) {
      const idx = room.players.findIndex((p) => p.id === socket.id);
      if (idx !== -1) {
        room.players.splice(idx, 1);
        if (room.players.length === 0) rooms.delete(code);
        else io.to(code).emit("room-updated", publicRoomState(room));
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Mafia Noir Server running on port ${PORT}`));
