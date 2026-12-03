const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" }, maxHttpBufferSize: 1e6 });

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();
const MAFIA_ROLES = new Set(["mafia", "silencer"]);

function generateCode() {
  return "SHADOW-" + Math.floor(100 + Math.random() * 900);
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function sanitizeAvatar(av) {
  if (typeof av !== "string") return "";
  if (av.startsWith("data:image/") && av.length <= 45000) return av;
  return "";
}

function publicRoomState(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    maxPlayers: room.maxPlayers || 8,
    phase: room.phase,
    round: room.round,
    accusedId: room.accusedId,
    defenseExtendedUsed: room.defenseExtendedUsed,
    accusations: room.accusations,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      frame: p.frame || "gold",
      avatar: p.avatar || "",
      alive: p.alive,
      silenced: p.silenced,
      speaking: p.speaking,
      mayorRevealed: p.mayorRevealed,
      roleId: !p.alive || p.mayorRevealed || room.phase === "gameover" ? p.roleId : null
    }))
  };
}

function emitWillOnDeath(room, player) {
  const willText = player.will && player.will.trim()
    ? player.will.trim()
    : `لم يترك ${player.name} وصية مكتوبة قبل رحيله.`;
  io.to(room.code).emit("permanent-will", {
    playerName: player.name,
    roleId: player.roleId,
    text: willText
  });
}

function checkWin(room) {
  const alive = room.players.filter((p) => p.alive);
  const mafiaAlive = alive.filter((p) => MAFIA_ROLES.has(p.roleId)).length;
  if (mafiaAlive === 0) {
    room.phase = "gameover";
    io.to(room.code).emit("game-over", { winner: "town", state: publicRoomState(room) });
    return true;
  }
  if (mafiaAlive >= alive.length - mafiaAlive) {
    room.phase = "gameover";
    io.to(room.code).emit("game-over", { winner: "mafia", state: publicRoomState(room) });
    return true;
  }
  return false;
}

io.on("connection", (socket) => {
  socket.on("create-room", ({ playerName, frame, avatar, maxPlayers }) => {
    const code = generateCode();
    const cap = [6, 8, 12].includes(Number(maxPlayers)) ? Number(maxPlayers) : 8;
    const room = {
      code,
      hostId: socket.id,
      maxPlayers: cap,
      phase: "lobby",
      round: 1,
      accusedId: null,
      defenseExtendedUsed: false,
      accusations: {},
      votes: {},
      players: [{
        id: socket.id,
        name: (playerName || "المضيف").trim().slice(0, 18),
        frame: frame || "gold",
        avatar: sanitizeAvatar(avatar),
        alive: true,
        silenced: false,
        speaking: false,
        mayorRevealed: false,
        docSelfUsed: false,
        vigBullets: 1,
        will: "",
        roleId: null
      }],
      nightActions: { mafiaTarget: null, silenceTarget: null, docTarget: null, vigTarget: null, lastSilenced: null }
    };
    rooms.set(code, room);
    socket.join(code);
    socket.emit("room-joined", { code, myId: socket.id, state: publicRoomState(room) });
  });

  socket.on("join-room", ({ code, playerName, frame, avatar }) => {
    const room = rooms.get((code || "").trim().toUpperCase());
    if (!room) return socket.emit("error-msg", "الغرفة غير موجودة.");
    if (room.phase !== "lobby") return socket.emit("error-msg", "اللعبة بدأت بالفعل.");
    if (room.players.length >= (room.maxPlayers || 12)) {
      return socket.emit("error-msg", `الغرفة ممتلئة (الحد الأقصى ${room.maxPlayers} لاعباً).`);
    }

    room.players.push({
      id: socket.id,
      name: (playerName || "لاعب").trim().slice(0, 18),
      frame: frame || "gold",
      avatar: sanitizeAvatar(avatar),
      alive: true,
      silenced: false,
      speaking: false,
      mayorRevealed: false,
      docSelfUsed: false,
      vigBullets: 1,
      will: "",
      roleId: null
    });
    socket.join(room.code);
    io.to(room.code).emit("room-updated", publicRoomState(room));
    socket.emit("room-joined", { code: room.code, myId: socket.id, state: publicRoomState(room) });
  });

  socket.on("set-room-mode", ({ code, maxPlayers }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || room.phase !== "lobby") return;
    if ([6, 8, 12].includes(Number(maxPlayers))) {
      room.maxPlayers = Number(maxPlayers);
      io.to(code).emit("room-updated", publicRoomState(room));
    }
  });

  socket.on("start-game", ({ code, roleList }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    if (!Array.isArray(roleList) || roleList.length !== room.players.length) {
      return socket.emit("error-msg", "عدد الكروت يجب أن يساوي عدد اللاعبين.");
    }

    const shuffled = shuffle(roleList);
    room.phase = "night";
    room.round = 1;
    room.accusedId = null;
    room.accusations = {};
    room.votes = {};
    room.defenseExtendedUsed = false;
    room.nightActions = { mafiaTarget: null, silenceTarget: null, docTarget: null, vigTarget: null, lastSilenced: null };

    room.players.forEach((p, idx) => {
      p.roleId = shuffled[idx];
      p.alive = true;
      p.silenced = false;
      p.mayorRevealed = false;
      p.docSelfUsed = false;
      p.vigBullets = 1;
      p.will = "";
    });

    const mafiaList = room.players.filter((p) => MAFIA_ROLES.has(p.roleId)).map((p) => ({ id: p.id, name: p.name, roleId: p.roleId }));
    room.players.forEach((p) => {
      io.to(p.id).emit("secret-role", {
        roleId: p.roleId,
        mafiaAllies: MAFIA_ROLES.has(p.roleId) ? mafiaList.filter((m) => m.id !== p.id) : []
      });
    });

    io.to(code).emit("room-updated", publicRoomState(room));
  });

  socket.on("night-action", ({ code, actionType, targetId }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== "night") return;
    const actor = room.players.find((p) => p.id === socket.id);
    if (!actor || !actor.alive) return;

    if (actionType === "mafia" && MAFIA_ROLES.has(actor.roleId)) {
      room.nightActions.mafiaTarget = targetId;
      room.players.filter((p) => MAFIA_ROLES.has(p.roleId)).forEach((m) => {
        io.to(m.id).emit("mafia-chat", { sender: "النظام", text: `🎯 اختار ${actor.name} استهداف أحد المقاعد.` });
      });
    } else if (actionType === "silencer" && actor.roleId === "silencer" && targetId !== room.nightActions.lastSilenced) {
      room.nightActions.silenceTarget = targetId;
      room.nightActions.lastSilenced = targetId;
    } else if (actionType === "doctor" && actor.roleId === "doctor") {
      if (targetId === actor.id && actor.docSelfUsed) return;
      if (targetId === actor.id) actor.docSelfUsed = true;
      room.nightActions.docTarget = targetId;
    } else if (actionType === "detective" && actor.roleId === "detective") {
      const target = room.players.find((p) => p.id === targetId);
      if (target) socket.emit("detective-result", { targetName: target.name, isMafia: MAFIA_ROLES.has(target.roleId) });
    } else if (actionType === "vigilante" && actor.roleId === "vigilante" && actor.vigBullets > 0) {
      actor.vigBullets = 0;
      room.nightActions.vigTarget = targetId;
    }
  });

  socket.on("resolve-dawn", ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || room.phase !== "night") return;

    const { mafiaTarget, docTarget, silenceTarget, vigTarget } = room.nightActions;
    room.players.forEach((p) => (p.silenced = false));
    const events = [];

    if (mafiaTarget) {
      const victim = room.players.find((p) => p.id === mafiaTarget);
      if (victim && victim.alive) {
        if (mafiaTarget === docTarget) events.push(`🛡️ أنقذ الطبيب ${victim.name} من محاولة اغتيال!`);
        else { victim.alive = false; events.push(`🩸 اغتيل ${victim.name} ليلاً.`); emitWillOnDeath(room, victim); }
      }
    }
    if (vigTarget) {
      const vt = room.players.find((p) => p.id === vigTarget);
      const vig = room.players.find((p) => p.roleId === "vigilante");
      if (vt && vt.alive) {
        vt.alive = false; events.push(`🎯 أصاب القناص ${vt.name}.`); emitWillOnDeath(room, vt);
        if (!MAFIA_ROLES.has(vt.roleId) && vig && vig.alive) { vig.alive = false; events.push(`💔 خرج القناص ${vig.name} لقتله بريئاً.`); emitWillOnDeath(room, vig); }
      }
    }
    if (silenceTarget) {
      const sp = room.players.find((p) => p.id === silenceTarget);
      if (sp && sp.alive) { sp.silenced = true; events.push(`🔇 تم تسكيت ${sp.name} طوال جولة النقاش!`); }
    }

    room.nightActions.mafiaTarget = null;
    room.nightActions.docTarget = null;
    room.nightActions.silenceTarget = null;
    room.nightActions.vigTarget = null;

    if (checkWin(room)) return;
    room.phase = "day";
    room.accusations = {};
    io.to(code).emit("dawn-events", { events, state: publicRoomState(room) });
  });

  socket.on("accuse-player", ({ code, targetId }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== "day") return;
    room.accusations[targetId] = (room.accusations[targetId] || 0) + 1;
    io.to(code).emit("room-updated", publicRoomState(room));
  });

  socket.on("start-defense", ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    let topId = null, maxAcc = 0;
    Object.entries(room.accusations).forEach(([pid, cnt]) => {
      const p = room.players.find((x) => x.id === pid && x.alive);
      if (p && cnt > maxAcc) { maxAcc = cnt; topId = pid; }
    });
    if (!topId) { const firstAlive = room.players.find((p) => p.alive); if (firstAlive) topId = firstAlive.id; }
    room.phase = "defense";
    room.accusedId = topId;
    io.to(code).emit("room-updated", publicRoomState(room));
  });

  socket.on("extend-defense", ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== "defense" || room.defenseExtendedUsed) return;
    room.defenseExtendedUsed = true;
    io.to(code).emit("defense-extended", { extraSeconds: 15, state: publicRoomState(room) });
  });

  socket.on("start-vote", ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    room.phase = "vote"; room.votes = {};
    io.to(code).emit("room-updated", publicRoomState(room));
  });

  socket.on("cast-vote", ({ code, targetId }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== "vote") return;
    const voter = room.players.find((p) => p.id === socket.id);
    if (!voter || !voter.alive) return;
    room.votes[socket.id] = targetId;

    const aliveCount = room.players.filter((p) => p.alive).length;
    if (Object.keys(room.votes).length >= aliveCount) {
      const tally = {};
      Object.entries(room.votes).forEach(([vid, tid]) => {
        if (!tid) return;
        const vp = room.players.find((p) => p.id === vid);
        tally[tid] = (tally[tid] || 0) + (vp && vp.roleId === "mayor" && vp.mayorRevealed ? 2 : 1);
      });
      let maxV = 0, topId = null, tie = false;
      Object.entries(tally).forEach(([pid, cnt]) => { if (cnt > maxV) { maxV = cnt; topId = pid; tie = false; } else if (cnt === maxV) tie = true; });
      if (!tie && topId) {
        const victim = room.players.find((p) => p.id === topId);
        if (victim) {
          victim.alive = false;
          emitWillOnDeath(room, victim);
          if (victim.roleId === "joker") {
            room.phase = "gameover";
            io.to(code).emit("game-over", { winner: "joker", jokerName: victim.name, state: publicRoomState(room) });
            return;
          }
        }
      }
      if (checkWin(room)) return;
      room.round++; room.phase = "night";
      io.to(code).emit("room-updated", publicRoomState(room));
    }
  });

  socket.on("save-will", ({ code, text }) => {
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.find((x) => x.id === socket.id);
    if (p) p.will = (text || "").slice(0, 240);
  });

  socket.on("mayor-reveal", ({ code }) => {
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.find((x) => x.id === socket.id);
    if (p && p.alive && p.roleId === "mayor") { p.mayorRevealed = true; io.to(code).emit("room-updated", publicRoomState(room)); }
  });

  socket.on("table-chat", ({ code, text }) => {
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.find((x) => x.id === socket.id);
    if (!p || !p.alive || p.silenced) return;
    io.to(code).emit("table-chat", { senderId: p.id, sender: p.name, text: (text || "").slice(0, 140) });
  });

  socket.on("mafia-chat", ({ code, text }) => {
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.find((x) => x.id === socket.id);
    if (!p || !p.alive || !MAFIA_ROLES.has(p.roleId)) return;
    room.players.filter((m) => MAFIA_ROLES.has(m.roleId)).forEach((m) => {
      io.to(m.id).emit("mafia-chat", { sender: p.name, text: (text || "").slice(0, 120) });
    });
  });

  socket.on("table-reaction", ({ code, emoji }) => {
    const room = rooms.get(code);
    if (!room) return;
    io.to(code).emit("table-reaction", { playerId: socket.id, emoji });
  });

  socket.on("mic-state", ({ code, speaking }) => {
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.find((x) => x.id === socket.id);
    if (p) { p.speaking = Boolean(speaking) && p.alive && !p.silenced; io.to(code).emit("room-updated", publicRoomState(room)); }
  });

  socket.on("webrtc-signal", ({ to, signal }) => {
    io.to(to).emit("webrtc-signal", { from: socket.id, signal });
  });

  socket.on("disconnect", () => {
    for (const [code, room] of rooms.entries()) {
      const idx = room.players.findIndex((p) => p.id === socket.id);
      if (idx !== -1) {
        room.players.splice(idx, 1);
        if (room.players.length === 0) rooms.delete(code);
        else { if (room.hostId === socket.id) room.hostId = room.players[0].id; io.to(code).emit("room-updated", publicRoomState(room)); }
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Shadow Table Server listening on port ${PORT}`));
