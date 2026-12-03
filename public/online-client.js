// Shadow Table (طاولة الظل) — Socket.io + WebRTC + PWA Client Bridge
(function () {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  if (typeof io !== "function") return;

  const socket = io();
  const peers = new Map();
  let localStream = null;
  let onlineCode = null;
  let mySocketId = null;
  let isOnlineMode = false;

  const ICE_CFG = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

  async function ensureMicStream() {
    if (localStream) return localStream;
    localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    return localStream;
  }

  async function createPeer(targetId, initiator) {
    if (peers.has(targetId)) return peers.get(targetId);
    const pc = new RTCPeerConnection(ICE_CFG);
    peers.set(targetId, pc);
    if (localStream) localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
    pc.onicecandidate = (e) => {
      if (e.candidate) socket.emit("webrtc-signal", { to: targetId, signal: { candidate: e.candidate } });
    };
    pc.ontrack = (e) => {
      let audio = document.getElementById("audio_" + targetId);
      if (!audio) {
        audio = document.createElement("audio");
        audio.id = "audio_" + targetId;
        audio.autoplay = true;
        document.body.appendChild(audio);
      }
      audio.srcObject = e.streams[0];
    };
    if (initiator) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit("webrtc-signal", { to: targetId, signal: { sdp: pc.localDescription } });
    }
    return pc;
  }

  socket.on("webrtc-signal", async ({ from, signal }) => {
    const pc = await createPeer(from, false);
    if (signal.sdp) {
      await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      if (signal.sdp.type === "offer") {
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        socket.emit("webrtc-signal", { to: from, signal: { sdp: pc.localDescription } });
      }
    } else if (signal.candidate) {
      await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
    }
  });

  window.ShadowOnline = {
    isActive: () => isOnlineMode,
    createRoom: (playerName, frame, avatar, maxPlayers) => {
      isOnlineMode = true;
      socket.emit("create-room", { playerName, frame, avatar, maxPlayers });
    },
    joinRoom: (code, playerName, frame, avatar) => {
      isOnlineMode = true;
      socket.emit("join-room", { code, playerName, frame, avatar });
    },
    setRoomMode: (maxPlayers) => {
      if (onlineCode) socket.emit("set-room-mode", { code: onlineCode, maxPlayers });
    },
    startGame: (roleList) => socket.emit("start-game", { code: onlineCode, roleList }),
    sendNightAction: (actionType, targetId) => socket.emit("night-action", { code: onlineCode, actionType, targetId }),
    resolveDawn: () => socket.emit("resolve-dawn", { code: onlineCode }),
    accuse: (targetId) => socket.emit("accuse-player", { code: onlineCode, targetId }),
    startDefense: () => socket.emit("start-defense", { code: onlineCode }),
    extendDefense: () => socket.emit("extend-defense", { code: onlineCode }),
    startVote: () => socket.emit("start-vote", { code: onlineCode }),
    castVote: (targetId) => socket.emit("cast-vote", { code: onlineCode, targetId }),
    saveWill: (text) => socket.emit("save-will", { code: onlineCode, text }),
    mayorReveal: () => socket.emit("mayor-reveal", { code: onlineCode }),
    sendChat: (text) => socket.emit("table-chat", { code: onlineCode, text }),
    sendMafiaChat: (text) => socket.emit("mafia-chat", { code: onlineCode, text }),
    sendReaction: (emoji) => socket.emit("table-reaction", { code: onlineCode, emoji }),
    toggleVoice: async (enabled, peerIds = []) => {
      if (enabled) {
        await ensureMicStream();
        localStream.getTracks().forEach((t) => (t.enabled = true));
        for (const pid of peerIds) {
          if (pid !== mySocketId && !peers.has(pid)) {
            await createPeer(pid, true);
          }
        }
      } else if (localStream) {
        localStream.getTracks().forEach((t) => (t.enabled = false));
      }
      socket.emit("mic-state", { code: onlineCode, speaking: enabled });
    }
  };

  socket.on("error-msg", (msg) => {
    window.dispatchEvent(new CustomEvent("shadow:error", { detail: msg }));
  });

  socket.on("room-joined", ({ code, myId, state }) => {
    onlineCode = code;
    mySocketId = myId;
    if (document.getElementById("roomCodeDisplay")) document.getElementById("roomCodeDisplay").textContent = code;
    window.dispatchEvent(new CustomEvent("shadow:room-sync", { detail: { state, myId } }));
  });

  socket.on("room-updated", (state) => {
    window.dispatchEvent(new CustomEvent("shadow:room-sync", { detail: { state, myId: mySocketId } }));
  });

  socket.on("secret-role", ({ roleId, mafiaAllies }) => {
    window.dispatchEvent(new CustomEvent("shadow:secret-role", { detail: { roleId, mafiaAllies } }));
  });

  socket.on("permanent-will", (payload) => {
    window.dispatchEvent(new CustomEvent("shadow:permanent-will", { detail: payload }));
  });

  socket.on("dawn-events", (payload) => {
    window.dispatchEvent(new CustomEvent("shadow:dawn-events", { detail: payload }));
  });

  socket.on("defense-extended", (payload) => {
    window.dispatchEvent(new CustomEvent("shadow:defense-extended", { detail: payload }));
  });

  socket.on("table-chat", (msg) => {
    window.dispatchEvent(new CustomEvent("shadow:table-chat", { detail: msg }));
  });

  socket.on("mafia-chat", (msg) => {
    window.dispatchEvent(new CustomEvent("shadow:mafia-chat", { detail: msg }));
  });

  socket.on("table-reaction", (payload) => {
    window.dispatchEvent(new CustomEvent("shadow:table-reaction", { detail: payload }));
  });

  socket.on("detective-result", (payload) => {
    window.dispatchEvent(new CustomEvent("shadow:detective-result", { detail: payload }));
  });

  socket.on("game-over", (payload) => {
    window.dispatchEvent(new CustomEvent("shadow:game-over", { detail: payload }));
  });
})();
