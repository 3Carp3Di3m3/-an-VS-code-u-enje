// ============================================================================
//  Multiplayer Quiz Game — the SERVER (the "referee")
// ----------------------------------------------------------------------------
//  Big idea: every player's browser is "dumb" — it only shows screens and
//  sends button clicks. THIS server holds the real truth: who is in each room,
//  what the questions are, the CORRECT answers, and everyone's score.
//  That's what stops players from cheating, and it's the core lesson of
//  building anything multiplayer.
// ============================================================================

const express = require("express");           // serves our HTML/CSS/JS files
const http = require("http");                 // Node's built-in web server
const { Server } = require("socket.io");      // the real-time messaging library

const app = express();
const server = http.createServer(app);        // Socket.IO needs the raw http server
const io = new Server(server);                // "io" = talk to ALL connected players

// Serve everything in the /public folder (index.html, style.css, client.js)
app.use(express.static("public"));

// ----------------------------------------------------------------------------
//  Game state — lives in memory (a plain object). When the server restarts,
//  all games are forgotten. That's fine for an MVP; a database comes later.
//
//  rooms = {
//    "4821": {
//      hostId: "<socket id of the host>",
//      players: { "<socketId>": { name: "Sam", score: 0 } },
//      questions: [ ... fetched from Open Trivia DB ... ],
//      current: 0,                 // index of the question being asked
//      answers: { "<socketId>": { choice, timeMs } },  // answers this round
//      questionStart: 1234567890,  // when the current question was sent
//      timer: <NodeJS timeout>     // so we can cancel it if needed
//    }
//  }
// ----------------------------------------------------------------------------
const rooms = {};

const QUESTION_TIME_MS = 15000;   // 15 seconds to answer each question
const MAX_POINTS = 1000;          // fastest correct answer earns this many points

// Make a random 4-digit room code that isn't already taken.
function makeRoomCode() {
  let code;
  do {
    code = String(Math.floor(1000 + Math.random() * 9000));
  } while (rooms[code]);
  return code;
}

// Turn the players object into a simple sorted leaderboard array for sending.
function leaderboard(room) {
  return Object.values(room.players)
    .map((p) => ({ name: p.name, score: p.score }))
    .sort((a, b) => b.score - a.score);
}

// The Open Trivia DB sends text with HTML entities like &quot; and &#039;.
// This swaps the common ones back to normal characters so questions read cleanly.
function decodeEntities(text) {
  const map = {
    "&quot;": '"', "&#039;": "'", "&amp;": "&",
    "&lt;": "<", "&gt;": ">", "&eacute;": "é", "&rsquo;": "’",
  };
  return text.replace(/&quot;|&#039;|&amp;|&lt;|&gt;|&eacute;|&rsquo;/g, (m) => map[m]);
}

// Fetch questions from Open Trivia DB (free, no API key — just like the weather app).
// Returns an array of { question, choices: [4 shuffled], correct }.
async function fetchQuestions(amount = 5) {
  const url = `https://opentdb.com/api.php?amount=${amount}&type=multiple`;
  const res = await fetch(url);              // Node 18+ has fetch built in
  const data = await res.json();

  return data.results.map((q) => {
    const correct = decodeEntities(q.correct_answer);
    const choices = [...q.incorrect_answers.map(decodeEntities), correct];
    // Shuffle so the correct answer isn't always last.
    for (let i = choices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [choices[i], choices[j]] = [choices[j], choices[i]];
    }
    return { question: decodeEntities(q.question), choices, correct };
  });
}

// ----------------------------------------------------------------------------
//  Send the current question to everyone in the room.
//  IMPORTANT: we send the choices but NOT the correct answer — the server keeps
//  that secret until the timer ends. (Try it: watch the socket messages in your
//  browser and you'll see the answer never leaks early.)
// ----------------------------------------------------------------------------
function sendQuestion(code) {
  const room = rooms[code];
  if (!room) return;

  const q = room.questions[room.current];
  room.answers = {};                       // fresh answers for this round
  room.questionStart = Date.now();

  io.to(code).emit("question", {
    number: room.current + 1,
    total: room.questions.length,
    question: q.question,
    choices: q.choices,
    timeMs: QUESTION_TIME_MS,
  });

  // When time runs out, score the round and reveal the answer.
  room.timer = setTimeout(() => endQuestion(code), QUESTION_TIME_MS);
}

// Score everyone, reveal the correct answer, then move on (or finish the game).
function endQuestion(code) {
  const room = rooms[code];
  if (!room) return;
  clearTimeout(room.timer);

  const q = room.questions[room.current];

  // Award points: correct answers earn more the faster they came in.
  for (const [id, ans] of Object.entries(room.answers)) {
    if (ans.choice === q.correct && room.players[id]) {
      const fractionLeft = 1 - ans.timeMs / QUESTION_TIME_MS;   // 1.0 = instant
      const points = Math.round(MAX_POINTS * Math.max(0, fractionLeft));
      room.players[id].score += Math.max(points, 100);          // min 100 for correct
    }
  }

  io.to(code).emit("questionResults", {
    correct: q.correct,
    leaderboard: leaderboard(room),
  });

  room.current++;

  // Next question after a short pause, or end the game.
  if (room.current < room.questions.length) {
    setTimeout(() => sendQuestion(code), 4000);
  } else {
    setTimeout(() => {
      io.to(code).emit("gameOver", { leaderboard: leaderboard(room) });
    }, 4000);
  }
}

// ----------------------------------------------------------------------------
//  Every time a browser connects, this runs. "socket" = one player's connection.
//  We set up listeners for each message ("event") that player might send us.
// ----------------------------------------------------------------------------
io.on("connection", (socket) => {
  console.log("A player connected:", socket.id);

  // --- Host creates a new room --------------------------------------------
  socket.on("createRoom", () => {
    const code = makeRoomCode();
    rooms[code] = { hostId: socket.id, players: {}, questions: [], current: 0 };
    socket.join(code);                       // put the host's socket in the room
    socket.data.code = code;                 // remember which room this socket is in
    socket.emit("roomCreated", { code });
    console.log("Room created:", code);
  });

  // --- A player joins an existing room ------------------------------------
  socket.on("joinRoom", ({ code, name }) => {
    const room = rooms[code];
    if (!room) return socket.emit("errorMsg", "No game with that code.");
    if (room.current > 0 || room.questions.length > 0)
      return socket.emit("errorMsg", "That game has already started.");

    const cleanName = String(name || "Player").slice(0, 16).trim() || "Player";
    room.players[socket.id] = { name: cleanName, score: 0 };
    socket.join(code);
    socket.data.code = code;

    socket.emit("joined", { code, name: cleanName });
    // Tell EVERYONE in the room (host + all players) the updated player list.
    io.to(code).emit("lobby", { players: leaderboard(room) });
    console.log(`${cleanName} joined room ${code}`);
  });

  // --- Host starts the game -----------------------------------------------
  socket.on("startGame", async () => {
    const code = socket.data.code;
    const room = rooms[code];
    if (!room || room.hostId !== socket.id) return;      // only the host can start
    if (Object.keys(room.players).length === 0)
      return socket.emit("errorMsg", "Wait for at least one player to join.");

    try {
      room.questions = await fetchQuestions(5);
      room.current = 0;
      io.to(code).emit("gameStarting");
      setTimeout(() => sendQuestion(code), 1500);
    } catch (err) {
      console.error(err);
      socket.emit("errorMsg", "Couldn't load questions. Try again.");
    }
  });

  // --- A player submits an answer -----------------------------------------
  socket.on("answer", ({ choice }) => {
    const code = socket.data.code;
    const room = rooms[code];
    if (!room || !room.players[socket.id]) return;
    if (room.answers[socket.id]) return;                 // only first answer counts

    room.answers[socket.id] = {
      choice,
      timeMs: Date.now() - room.questionStart,           // how long they took
    };

    // If everyone has answered, don't wait for the full timer — end early.
    if (Object.keys(room.answers).length >= Object.keys(room.players).length) {
      endQuestion(code);
    }
  });

  // --- Host wants to play again -------------------------------------------
  socket.on("playAgain", () => {
    const code = socket.data.code;
    const room = rooms[code];
    if (!room || room.hostId !== socket.id) return;
    room.questions = [];
    room.current = 0;
    for (const p of Object.values(room.players)) p.score = 0;
    io.to(code).emit("lobby", { players: leaderboard(room) });
    io.to(code).emit("backToLobby");
  });

  // --- Someone closed their tab / lost connection -------------------------
  socket.on("disconnect", () => {
    const code = socket.data.code;
    const room = rooms[code];
    if (!room) return;

    if (room.hostId === socket.id) {
      // Host left → close the room for everyone.
      io.to(code).emit("errorMsg", "The host left. Game over.");
      delete rooms[code];
    } else if (room.players[socket.id]) {
      delete room.players[socket.id];
      io.to(code).emit("lobby", { players: leaderboard(room) });
    }
    console.log("A player disconnected:", socket.id);
  });
});

// Use the port our host gives us (Render/Railway set process.env.PORT);
// fall back to 3000 when running on your own computer.
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n  Quiz game running on port ${PORT}\n`);
});
