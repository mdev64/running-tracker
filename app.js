// ---------- Schedule ----------
const COLORS = {
  warmup: "var(--warm)",
  run: "var(--run)",
  fast: "var(--fast)",
  recover: "var(--recover)",
  cooldown: "var(--cool)",
};

const step = (type, name, min, speed, detail = "") => ({ type, name, sec: min * 60, speed, detail });
const warmup = () => step("warmup", "Warm-up", 5, "5.0", "Brisk walk");
const cooldown = () => step("cooldown", "Cool-down", 5, "4.5", "Easy walk");

function intervals(rounds) {
  const out = [];
  for (let i = 1; i <= rounds; i++) {
    out.push(step("fast", "Fast", 2, "9.0–10.0", `Round ${i} of ${rounds}`));
    out.push(step("recover", "Recover", 2, "5.5–6.0", `Round ${i} of ${rounds}`));
  }
  return out;
}

const WORKOUTS = [
  {
    day: "Monday", dow: 1, title: "Speed Intervals",
    steps: [warmup(), ...intervals(5), cooldown()],
  },
  {
    day: "Wednesday", dow: 3, title: "Steady Aerobic Run",
    steps: [warmup(), step("run", "Steady Run", 25, "7.5–8.5", "Continuous, comfortable pace"), cooldown()],
  },
  {
    day: "Friday", dow: 5, title: "Progression Run",
    steps: [
      warmup(),
      step("run", "Progression 1", 10, "7.5", "Settle in"),
      step("run", "Progression 2", 10, "8.5", "Pick it up"),
      step("fast", "Progression 3", 5, "9.0–9.5", "Strong finish"),
      cooldown(),
    ],
  },
];

// Testing aid: add ?speed=30 to the URL to run the clock 30× faster.
const SPEED = Number(new URLSearchParams(location.search).get("speed")) || 1;

// ---------- Helpers ----------
const $ = (id) => document.getElementById(id);
const fmt = (s) => {
  s = Math.max(0, Math.ceil(s));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const totalSec = (w) => w.steps.reduce((a, s) => a + s.sec, 0);
const speakSpeed = (s) => s.replace("–", " to ") + " kilometers per hour";

function show(id) {
  document.querySelectorAll(".screen").forEach((el) => el.classList.toggle("active", el.id === id));
  window.scrollTo(0, 0);
}

// ---------- Audio / voice / vibration ----------
let audioCtx;
let muted = false;

function toggleMute() {
  muted = !muted;
  if (muted) window.speechSynthesis?.cancel();
  const btn = $("btn-mute");
  btn.classList.toggle("is-muted", muted);
  btn.setAttribute("aria-pressed", String(muted));
  btn.setAttribute("aria-label", muted ? "Unmute sound" : "Mute sound");
}
function initAudio() {
  audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") audioCtx.resume();
}
function beep(freq = 880, dur = 0.15, delay = 0) {
  if (!audioCtx || muted) return;
  const t = audioCtx.currentTime + delay;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.4, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}
function speak(text) {
  if (muted || !("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1;
  speechSynthesis.speak(u);
}
const vibrate = (p) => navigator.vibrate?.(p);

// ---------- Wake lock (keep screen on during workout) ----------
let wakeLock = null;
async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
  } catch { /* not allowed – ignore */ }
}
function releaseWakeLock() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.running) requestWakeLock();
});

// ---------- Day screen ----------
function renderDays() {
  const today = new Date().getDay();
  $("day-list").innerHTML = "";
  WORKOUTS.forEach((w, i) => {
    const btn = document.createElement("button");
    btn.className = "day-card" + (w.dow === today ? " today" : "");
    btn.innerHTML = `
      <div class="day-badge">${w.day.slice(0, 3)}</div>
      <div class="day-info">
        ${w.dow === today ? '<div class="tag">Today</div>' : ""}
        <strong>${w.title}</strong>
        <span>${w.day} · ${totalSec(w) / 60} mins</span>
      </div>
      <span class="muted" aria-hidden="true">›</span>`;
    btn.addEventListener("click", () => openOverview(i));
    $("day-list").append(btn);
  });
}

// ---------- Overview screen ----------
let current = null;

function openOverview(i) {
  current = WORKOUTS[i];
  $("ov-title").textContent = current.title;
  $("ov-sub").textContent = `${current.day} · ${totalSec(current) / 60} mins`;
  $("ov-steps").innerHTML = current.steps
    .map(
      (s) => `
      <li style="--c:${COLORS[s.type]}">
        <div>
          <div class="s-name">${s.name}${s.detail.startsWith("Round") ? ` <span class="muted">· ${s.detail}</span>` : ""}</div>
          <div class="s-speed">${s.speed} km/h</div>
        </div>
        <div class="s-time">${fmt(s.sec)}</div>
      </li>`
    )
    .join("");
  show("screen-overview");
}

// ---------- Workout engine ----------
// Time is measured from real timestamps so it stays accurate even if the
// browser throttles timers (e.g. screen dims briefly).
const state = {
  running: false,
  elapsedBefore: 0, // seconds accumulated before current resume
  resumedAt: 0,     // performance.now() at last resume
  index: -1,        // current step index
  lastSecond: null,
  timer: null,
};

function elapsed() {
  return state.elapsedBefore + (state.running ? ((performance.now() - state.resumedAt) / 1000) * SPEED : 0);
}

function locate(t) {
  let acc = 0;
  for (let i = 0; i < current.steps.length; i++) {
    const s = current.steps[i];
    if (t < acc + s.sec) return { i, start: acc, remaining: acc + s.sec - t };
    acc += s.sec;
  }
  return null; // finished
}

function startWorkout() {
  initAudio();
  Object.assign(state, { running: true, elapsedBefore: 0, resumedAt: performance.now(), index: -1, lastSecond: null });
  $("run-day").textContent = `${current.day} · ${current.title}`;
  setPauseUI(false);
  document.body.classList.remove("paused");
  show("screen-run");
  requestWakeLock();
  clearInterval(state.timer);
  state.timer = setInterval(tick, 200);
  tick();
}

function enterStep(i) {
  const s = current.steps[i];
  const next = current.steps[i + 1];
  state.index = i;

  document.documentElement.style.setProperty("--phase", COLORS[s.type]);
  $("run-phase").textContent = s.name;
  $("run-detail").textContent = s.detail;
  $("run-speed").textContent = s.speed;
  $("run-next").textContent = next ? `${next.name} · ${next.speed} km/h · ${fmt(next.sec)}` : "Finish 🎉";

  // Cue
  beep(1046, 0.25);
  beep(1318, 0.35, 0.25);
  vibrate([300, 100, 300]);
  const mins = s.sec / 60;
  speak(`${s.name}. ${s.detail ? s.detail + "." : ""} Set speed to ${speakSpeed(s.speed)}, for ${mins} minute${mins === 1 ? "" : "s"}.`);
}

function tick() {
  const t = elapsed();
  const total = totalSec(current);
  const pos = locate(t);

  if (!pos) return finishWorkout();
  if (pos.i !== state.index) enterStep(pos.i);

  const s = current.steps[pos.i];
  $("run-timer").textContent = fmt(pos.remaining);
  $("run-total").textContent = `${fmt(total - t)} left`;
  $("run-progress").style.width = `${(t / total) * 100}%`;
  $("run-phase-progress").style.width = `${((s.sec - pos.remaining) / s.sec) * 100}%`;
  $("run-card").classList.toggle("ending", pos.remaining <= 10);

  // Countdown beeps for last 3 seconds of a step, halfway voice cue on long steps
  const sec = Math.ceil(pos.remaining);
  if (sec !== state.lastSecond && state.running) {
    state.lastSecond = sec;
    if (sec <= 3 && sec >= 1) {
      beep(660, 0.12);
      vibrate(80);
    }
    if (sec === 10 && s.sec >= 60) {
      const next = current.steps[pos.i + 1];
      speak(next ? `10 seconds. Next, ${next.name}, ${speakSpeed(next.speed)}.` : "10 seconds. Almost done!");
    }
    if (s.sec >= 600 && sec === Math.round(s.sec / 2)) {
      speak(`Halfway through ${s.name}. Keep going!`);
    }
  }
}

function togglePause() {
  if (state.running) {
    state.elapsedBefore = elapsed();
    state.running = false;
    setPauseUI(true);
    document.body.classList.add("paused");
    window.speechSynthesis?.cancel();
    speak("Paused");
    releaseWakeLock();
  } else {
    initAudio();
    state.resumedAt = performance.now();
    state.running = true;
    setPauseUI(false);
    document.body.classList.remove("paused");
    speak("Resuming");
    requestWakeLock();
  }
  tick();
}

function skipStep() {
  const pos = locate(elapsed());
  if (!pos) return;
  state.elapsedBefore = pos.start + current.steps[pos.i].sec;
  state.resumedAt = performance.now();
  state.lastSecond = null;
  tick();
}

function stopWorkout() {
  if (!confirm("Stop this workout?")) return;
  clearInterval(state.timer);
  state.running = false;
  window.speechSynthesis?.cancel();
  releaseWakeLock();
  document.body.classList.remove("paused");
  show("screen-overview");
}

function finishWorkout() {
  clearInterval(state.timer);
  state.running = false;
  releaseWakeLock();
  beep(784, 0.2);
  beep(988, 0.2, 0.2);
  beep(1318, 0.5, 0.4);
  vibrate([200, 100, 200, 100, 500]);
  speak("Workout complete. Great job!");
  $("done-sub").textContent = `${current.title} · ${totalSec(current) / 60} mins done`;
  show("screen-done");
}

// ---------- Wire up ----------
$("btn-back").addEventListener("click", () => show("screen-days"));
$("btn-start").addEventListener("click", startWorkout);
$("btn-pause").addEventListener("click", togglePause);
$("btn-skip").addEventListener("click", skipStep);
$("btn-mute").addEventListener("click", toggleMute);
$("btn-stop").addEventListener("click", stopWorkout);
$("btn-home").addEventListener("click", () => show("screen-days"));

renderDays();

function setPauseUI(paused) {
  $("btn-pause").classList.toggle("is-paused", paused);
  $("btn-pause").setAttribute("aria-label", paused ? "Resume" : "Pause");
  $("pause-label").textContent = paused ? "Resume" : "Pause";
}
