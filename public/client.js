// ============================================================================
//  The CLIENT — runs in each player's browser.
// ----------------------------------------------------------------------------
//  It does two jobs:
//   1) When you click a button, it SENDS a message to the server (socket.emit).
//   2) When the server SENDS a message, it updates what's on screen (socket.on).
//  The client never decides scores or correct answers — the server is the boss.
// ============================================================================

const socket = io();            // connect to the server that served this page

let isHost = false;             // am I the host of this room?
let myCode = null;              // the room code I'm in
let timerInterval = null;       // handle for the countdown ticking

// --- tiny helpers -----------------------------------------------------------
const $ = (id) => document.getElementById(id);

// Show one screen, hide the rest.
function show(screenId) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  $(screenId).classList.add("active");
}

// Build a <li> list of players/scores into a target element.
function renderList(el, players, withScore) {
  el.innerHTML = "";
  players.forEach((p) => {
    const li = document.createElement("li");
    li.textContent = withScore ? `${p.name}` : p.name;
    if (withScore) {
      const s = document.createElement("span");
      s.textContent = p.score;
      li.appendChild(s);
    }
    el.appendChild(li);
  });
}

// ============================================================================
//  SENDING messages to the server (things I do)
// ============================================================================

$("btn-host").onclick = () => {
  isHost = true;
  socket.emit("createRoom");           // ask the server to make a room
};

$("btn-join").onclick = () => {
  const code = $("input-code").value.trim();
  const name = $("input-name").value.trim();
  if (!code || !name) {
    $("home-error").textContent = "Enter a code AND a nickname.";
    return;
  }
  socket.emit("joinRoom", { code, name });
};

$("btn-start").onclick = () => socket.emit("startGame");
$("btn-again").onclick = () => socket.emit("playAgain");

// Remember a nickname between games (a small taste of your password-app skill).
$("input-name").value = localStorage.getItem("nickname") || "";
$("input-name").addEventListener("change", (e) =>
  localStorage.setItem("nickname", e.target.value)
);

// ============================================================================
//  RECEIVING messages from the server (things it tells me)
// ============================================================================

// The host's room was created → show the lobby with the code.
socket.on("roomCreated", ({ code }) => {
  myCode = code;
  $("room-code").textContent = code;
  show("screen-host-lobby");
});

// I successfully joined → show the "waiting" lobby.
socket.on("joined", ({ code }) => {
  myCode = code;
  show("screen-player-lobby");
});

// The player list changed → update whichever lobby I'm looking at.
socket.on("lobby", ({ players }) => {
  renderList($("host-players"), players, false);
  renderList($("player-players"), players, false);
});

socket.on("gameStarting", () => {
  $("q-text").textContent = "Get ready…";
  $("q-choices").innerHTML = "";
  $("q-status").textContent = "";
  show("screen-question");
});

// A new question arrived → draw it and start the countdown.
socket.on("question", ({ number, total, question, choices, timeMs }) => {
  $("q-number").textContent = `Question ${number} / ${total}`;
  $("q-text").textContent = question;
  $("q-status").textContent = "";

  const box = $("q-choices");
  box.innerHTML = "";
  choices.forEach((choice) => {
    const btn = document.createElement("button");
    btn.className = "choice";
    btn.textContent = choice;
    btn.onclick = () => {
      // Send my answer, then lock all the buttons.
      socket.emit("answer", { choice });
      btn.classList.add("picked");
      document.querySelectorAll(".choice").forEach((b) => (b.disabled = true));
      $("q-status").textContent = "Answer locked in! Waiting for others…";
    };
    box.appendChild(btn);
  });

  startCountdown(timeMs);
  show("screen-question");
});

// Time's up (or everyone answered) → reveal answer + leaderboard.
socket.on("questionResults", ({ correct, leaderboard }) => {
  stopCountdown();
  $("r-answer").textContent = `Correct answer: ${correct}`;
  renderList($("r-board"), leaderboard, true);
  show("screen-results");
});

// The whole game is done → show final ranking.
socket.on("gameOver", ({ leaderboard }) => {
  stopCountdown();
  renderList($("o-board"), leaderboard, true);
  // Show the right button depending on whether I'm the host.
  document.querySelectorAll(".host-only").forEach(
    (el) => (el.style.display = isHost ? "block" : "none")
  );
  document.querySelectorAll(".player-only").forEach(
    (el) => (el.style.display = isHost ? "none" : "block")
  );
  show("screen-over");
});

// Host clicked "Play Again" → everyone returns to the lobby.
socket.on("backToLobby", () => {
  show(isHost ? "screen-host-lobby" : "screen-player-lobby");
});

// Something went wrong (bad code, host left, etc.)
socket.on("errorMsg", (msg) => {
  if ($("screen-home").classList.contains("active")) {
    $("home-error").textContent = msg;
  } else {
    alert(msg);
  }
});

// ============================================================================
//  The countdown timer (just visual — the SERVER is the real clock)
// ============================================================================
function startCountdown(timeMs) {
  stopCountdown();
  const end = Date.now() + timeMs;
  const tick = () => {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    $("q-timer").textContent = left + "s";
    if (left <= 0) stopCountdown();
  };
  tick();
  timerInterval = setInterval(tick, 250);
}
function stopCountdown() {
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = null;
}
