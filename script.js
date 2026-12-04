const API_URL = "https://script.google.com/macros/s/AKfycbzOBA9mcSagHYs-vfRofrS-apDXRKHoSGQ1cTV-dU7-OKymYPrThAeB37MWcvpCtO2v0A/exec";

const SET_TEMP = 90.0;
const UPPER_LIMIT = 90.5;
const LOWER_LIMIT = 89.5;
const SENSORS = ["T111", "T112", "T113", "T114"];
const SENSOR_COLORS = {
  T111: "#0f62fe",
  T112: "#8a3ffc",
  T113: "#007d79",
  T114: "#d97706"
};

const REFRESH_MS = 30000;      // ดึงข้อมูลใหม่ทุก 30 วินาที
const MAX_CHART_POINTS = 500;  // จำนวนจุดสูงสุดบนกราฟ (เกินแล้วย่อให้อัตโนมัติ)
const LOG_PAGE_SIZE = 200;     // ตาราง DataLog แสดงทีละกี่แถว

let logs = [];              // ข้อมูลทั้งหมด เรียงตามเวลาแล้ว
let currentRows = [];       // ข้อมูลเฉพาะช่วงที่เลือก
let selectedSensor = "ALL";
let followLatest = true;    // true = แสดงวันล่าสุดให้เอง จนกว่าผู้ใช้จะเลือกวันที่เอง
let logLimit = LOG_PAGE_SIZE;
let chartInstance = null;
let lastSignature = "";
let isFetching = false;
let renderTimer = null;

const $ = (id) => document.getElementById(id);

function isNormal(val) {
  return val >= LOWER_LIMIT && val <= UPPER_LIMIT;
}

function formatDate(value) {
  const raw = String(value ?? "").trim();
  const isoDate = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoDate) return `${isoDate[1]}-${isoDate[2]}-${isoDate[3]}`;

  const dateString = raw.match(/^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})/);
  if (dateString) {
    const months = {
      Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
      Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12"
    };
    const month = months[dateString[1]];
    if (month) return `${dateString[3]}-${month}-${dateString[2].padStart(2, "0")}`;
  }

  return raw;
}

function formatTime(value) {
  const raw = String(value ?? "").trim();
  const time = raw.match(/(?:^|[T\s])(\d{1,2}):(\d{2})(?::(\d{2}))?(?=[.\sZ+-]|$)/);
  if (!time) return raw;

  const hour = time[1].padStart(2, "0");
  return `${hour}:${time[2]}${time[3] ? `:${time[3]}` : ""}`;
}

// แปลงข้อมูลแต่ละแถวครั้งเดียวตอนโหลด (ไม่ต้องแปลงซ้ำทุกครั้งที่วาดหน้า)
function normalizeRow(row) {
  const value = Number(row.Value);
  const date = formatDate(row.Date);
  let time = formatTime(row.Time);
  if (time.length === 5) time += ":00";
  if (!Number.isFinite(value) || !row.TempCode) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) return null;
  return { ...row, Value: value, _date: date, _time: time, _key: `${date} ${time}` };
}

function setSyncStatus(state, text) {
  const el = $("syncStatus");
  if (!el) return;
  el.className = `badge-sync ${state}`;
  el.textContent = text;
}

/* ---------- ช่วงวันเวลา ---------- */

function latestDate() {
  return logs.length ? logs[logs.length - 1]._date : "";
}

// ช่องเวลาเลือกเป็นชั่วโมง 00:00–23:00 (ตัวเลือกสิ้นสุด 09:00 หมายถึงถึง 09:59)
function populateTimeOptions() {
  [$("fromTime"), $("toTime")].forEach((select) => {
    for (let hour = 0; hour < 24; hour++) {
      const option = document.createElement("option");
      option.value = `${String(hour).padStart(2, "0")}:00`;
      option.textContent = option.value;
      select.appendChild(option);
    }
  });
  $("fromTime").value = "00:00";
  $("toTime").value = "23:00";
}

function readRange() {
  const date = $("selectedDate").value;
  if (!date) return { from: "", to: "" };
  return {
    from: `${date} ${$("fromTime").value}:00`,
    to: `${date} ${$("toTime").value.slice(0, 2)}:59:59`
  };
}

// logs เรียงตามเวลาอยู่แล้ว จึงใช้ binary search หาขอบช่วงได้ ไม่ต้องไล่กรองทุกแถว
function lowerBound(key) {
  let lo = 0;
  let hi = logs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (logs[mid]._key < key) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound(key) {
  let lo = 0;
  let hi = logs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (logs[mid]._key <= key) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function getRangeRows() {
  const { from, to } = readRange();
  if (from && to && from > to) return { rows: [], invalid: true };
  const start = from ? lowerBound(from) : 0;
  const end = to ? upperBound(to) : logs.length;
  return { rows: logs.slice(start, end), invalid: false };
}

function updateRangeSummary(rows, invalid) {
  const el = $("rangeSummary");
  el.classList.toggle("warn", invalid);
  if (invalid) {
    el.textContent = "เวลาเริ่มต้องไม่เกินเวลาสิ้นสุด";
  } else if (!rows.length) {
    el.textContent = "ไม่มีข้อมูลในวันและเวลาที่เลือก";
  } else {
    el.textContent = `แสดง ${rows.length.toLocaleString()} รายการ ` +
      `ตั้งแต่ ${rows[0]._time.slice(0, 5)} ถึง ${rows[rows.length - 1]._time.slice(0, 5)}`;
  }
}

/* ---------- การวาดหน้า ---------- */

async function fetchLogs() {
  if (isFetching) return;
  isFetching = true;
  setSyncStatus("syncing", "กำลังอัปเดต...");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(API_URL, { signal: controller.signal });
    const json = await res.json();
    const rows = json.status === "ok" && Array.isArray(json.data)
      ? json.data.map(normalizeRow).filter(Boolean)
      : [];

    if (!rows.length) {
      setSyncStatus("error", "ไม่พบข้อมูลใหม่");
      return;
    }

    rows.sort((a, b) => (a._key < b._key ? -1 : a._key > b._key ? 1 : 0));
    const last = rows[rows.length - 1];
    const signature = `${rows.length}|${last._key}|${last.TempCode}|${last.Value}`;
    if (signature === lastSignature) {
      setSyncStatus("ok", "อัปเดตล่าสุดสำเร็จ"); // ข้อมูลเท่าเดิม ไม่ต้องวาดใหม่
      return;
    }
    lastSignature = signature;

    logs = rows;
    renderCards();
    if (followLatest) $("selectedDate").value = latestDate(); // ยังไม่ได้เลือกวันเอง ให้ตามวันล่าสุด
    renderAll(false);
    setSyncStatus("ok", "อัปเดตล่าสุดสำเร็จ");
  } catch (err) {
    console.error("ดึงข้อมูลไม่สำเร็จ:", err);
    setSyncStatus("error", "เชื่อมต่อไม่สำเร็จ");
  } finally {
    clearTimeout(timeout);
    isFetching = false;
  }
}

function renderCards() {
  const latest = {};
  let found = 0;
  for (let i = logs.length - 1; i >= 0 && found < SENSORS.length; i--) {
    const row = logs[i];
    if (SENSORS.includes(row.TempCode) && !latest[row.TempCode]) {
      latest[row.TempCode] = row;
      found++;
    }
  }

  $("sensorCards").innerHTML = SENSORS.filter((code) => latest[code]).map((code) => {
    const row = latest[code];
    const ok = isNormal(row.Value);
    const rawDiff = Number((row.Value - SET_TEMP).toFixed(1));
    const sign = rawDiff > 0 ? `+${rawDiff.toFixed(1)}` : rawDiff.toFixed(1);
    return `
      <div class="sensor-card ${ok ? "" : "alert"}">
        <div class="sensor-top">
          <span class="sensor-code">${code}</span>
          <span class="status-pill ${ok ? "normal" : "alert"}">${ok ? "Normal" : "Out of Range"}</span>
        </div>
        <div class="temp-main">${row.Value.toFixed(1)} °C</div>
        <div class="temp-sub">Set: ${SET_TEMP.toFixed(1)} °C | เบี่ยงเบน: ${sign} °C</div>
      </div>`;
  }).join("");

  const last = logs[logs.length - 1];
  $("lastUpdate").textContent = `อัปเดตล่าสุด: ${last._date} ${last._time}`;
}

function renderAll(resetLog) {
  const { rows, invalid } = getRangeRows();
  currentRows = rows;
  if (resetLog) logLimit = LOG_PAGE_SIZE;
  updateRangeSummary(rows, invalid);
  renderChart();
  renderSummaryTable();
  renderLogTable();
}

function ensureChart() {
  if (chartInstance) return chartInstance;
  chartInstance = new Chart($("tempChart").getContext("2d"), {
    type: "line",
    data: { labels: [], datasets: [] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false, // ไม่มีแอนิเมชัน ลดอาการหน่วงตอนเปลี่ยนช่วง
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { ticks: { autoSkip: true, maxTicksLimit: 12, maxRotation: 0 } },
        y: { title: { display: true, text: "อุณหภูมิ (°C)" } }
      }
    }
  });
  return chartInstance;
}

function renderChart() {
  const rows = currentRows;
  const hasData = rows.length > 0;
  $("noDataNote").hidden = hasData;
  $("chartWrapper").hidden = !hasData;
  if (!hasData) return;

  const activeSensors = selectedSensor === "ALL" ? SENSORS : [selectedSensor];
  const sensorSet = new Set(activeSensors);
  const multiDay = rows[0]._date !== rows[rows.length - 1]._date;

  // นับจำนวนเวลาที่ไม่ซ้ำ เพื่อกำหนดว่าต้องย่อจุดหรือไม่
  let keyCount = 0;
  let prevKey = null;
  rows.forEach((r) => {
    if (r._key !== prevKey) {
      prevKey = r._key;
      keyCount++;
    }
  });
  const step = Math.max(1, Math.ceil(keyCount / MAX_CHART_POINTS));

  // รวมข้อมูลเป็นช่วง ๆ แล้วเก็บค่าที่เบี่ยงเบนจาก Set มากที่สุดไว้ จุดที่หลุดเกณฑ์จะได้ไม่หายไปตอนย่อ
  const labels = [];
  const series = {};
  activeSensors.forEach((code) => { series[code] = { value: [], dev: [] }; });
  let keyIndex = -1;
  prevKey = null;
  let minV = Infinity;
  let maxV = -Infinity;

  rows.forEach((r) => {
    if (r._key !== prevKey) {
      prevKey = r._key;
      keyIndex++;
      if (keyIndex % step === 0) {
        labels.push(multiDay ? `${r._date.slice(5)} ${r._time.slice(0, 5)}` : r._time);
      }
    }
    if (!sensorSet.has(r.TempCode)) return;
    const bucket = Math.floor(keyIndex / step);
    const dev = Math.abs(r.Value - SET_TEMP);
    const s = series[r.TempCode];
    if (s.value[bucket] === undefined || dev > s.dev[bucket]) {
      s.value[bucket] = r.Value;
      s.dev[bucket] = dev;
    }
    if (r.Value < minV) minV = r.Value;
    if (r.Value > maxV) maxV = r.Value;
  });

  const size = labels.length;
  const pointRadius = size > 80 ? 0 : 3;
  const datasets = activeSensors.map((code) => ({
    label: `${code} (Act)`,
    data: Array.from({ length: size }, (_, i) => series[code].value[i] ?? null),
    borderColor: SENSOR_COLORS[code],
    backgroundColor: SENSOR_COLORS[code],
    borderWidth: 2.2,
    tension: 0.25,
    spanGaps: true,
    pointRadius,
    pointHoverRadius: 4
  }));

  const line = (label, value, color, dash, width) => ({
    label,
    data: new Array(size).fill(value),
    borderColor: color,
    borderDash: dash,
    borderWidth: width,
    pointRadius: 0,
    pointHoverRadius: 0
  });
  datasets.push(
    line("Upper Limit (90.5 °C)", UPPER_LIMIT, "#dc2626", [6, 6], 1.5),
    line("Set Temp (90.0 °C)", SET_TEMP, "#16a34a", [], 1.5),
    line("Lower Limit (89.5 °C)", LOWER_LIMIT, "#ea580c", [6, 6], 1.5)
  );

  // แกนปกติ 89–91 °C ขยายเองถ้ามีค่านอกช่วง (จำกัดไว้ 80–100 กันค่าเซนเซอร์เสียทำให้กราฟแบน)
  const lo = Number.isFinite(minV) ? Math.min(89, Math.floor(minV * 2) / 2) : 89;
  const hi = Number.isFinite(maxV) ? Math.max(91, Math.ceil(maxV * 2) / 2) : 91;

  const chart = ensureChart();
  chart.data.labels = labels;
  chart.data.datasets = datasets;
  chart.options.scales.y.min = Math.max(80, lo);
  chart.options.scales.y.max = Math.min(100, hi);
  chart.update("none");
}

function renderSummaryTable() {
  const body = $("summaryTableBody");
  const acc = {};
  SENSORS.forEach((code) => {
    acc[code] = { n: 0, sum: 0, min: Infinity, max: -Infinity };
  });
  currentRows.forEach((r) => {
    const a = acc[r.TempCode];
    if (!a) return;
    a.n++;
    a.sum += r.Value;
    if (r.Value < a.min) a.min = r.Value;
    if (r.Value > a.max) a.max = r.Value;
  });

  const html = SENSORS.filter((code) => acc[code].n > 0).map((code) => {
    const a = acc[code];
    const avg = a.sum / a.n;
    const ok = isNormal(avg);
    return `
      <tr>
        <td><strong>${code}</strong></td>
        <td>${SET_TEMP.toFixed(1)} °C</td>
        <td>${avg.toFixed(2)} °C</td>
        <td>${a.min.toFixed(1)} °C</td>
        <td>${a.max.toFixed(1)} °C</td>
        <td><span class="status-pill ${ok ? "normal" : "alert"}">${ok ? "Normal" : "Check"}</span></td>
      </tr>`;
  });
  body.innerHTML = html.length
    ? html.join("")
    : '<tr><td colspan="6" class="empty-cell">ไม่มีข้อมูลในช่วงที่เลือก</td></tr>';
}

function renderLogTable() {
  const body = $("logTableBody");
  const moreBtn = $("logMore");
  const matches = selectedSensor === "ALL"
    ? currentRows.length
    : currentRows.reduce((n, r) => n + (r.TempCode === selectedSensor ? 1 : 0), 0);

  // ไล่จากแถวใหม่สุดย้อนขึ้นไป และแสดงแค่ logLimit แถว (ไม่สร้างหลายหมื่นแถวพร้อมกัน)
  const html = [];
  for (let i = currentRows.length - 1; i >= 0 && html.length < logLimit; i--) {
    const row = currentRows[i];
    if (selectedSensor !== "ALL" && row.TempCode !== selectedSensor) continue;
    const ok = isNormal(row.Value);
    html.push(`
      <tr>
        <td>${row._date}</td>
        <td>${row._time}</td>
        <td><strong>${row.TempCode}</strong></td>
        <td>${row.Value.toFixed(1)}</td>
        <td>${row.Unit ?? ""}</td>
        <td><span class="status-pill ${ok ? "normal" : "alert"}">${ok ? "Normal" : "Alert"}</span></td>
      </tr>`);
  }

  body.innerHTML = html.length
    ? html.join("")
    : '<tr><td colspan="6" class="empty-cell">ไม่มีข้อมูลในช่วงที่เลือก</td></tr>';
  $("logCount").textContent = matches
    ? `แสดง ${html.length.toLocaleString()} จาก ${matches.toLocaleString()} แถว (ใหม่สุดอยู่บน)`
    : "";
  const rest = matches - html.length;
  moreBtn.hidden = rest <= 0;
  moreBtn.textContent = `แสดงเพิ่ม (เหลืออีก ${rest.toLocaleString()} แถว)`;
}

/* ---------- ตัวรับเหตุการณ์ ---------- */

function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => renderAll(true), 120);
}

$("selectedDate").addEventListener("change", (e) => {
  if (!e.target.value) { // ลบวันที่ทิ้ง ให้กลับไปวันล่าสุด
    followLatest = true;
    e.target.value = latestDate();
  } else {
    followLatest = false; // ผู้ใช้เลือกวันเอง วันที่จะไม่เปลี่ยนตามข้อมูลใหม่
  }
  scheduleRender();
});

["fromTime", "toTime"].forEach((id) => {
  $(id).addEventListener("change", scheduleRender);
});

$("sensorTabs").addEventListener("click", (e) => {
  if (!e.target.classList.contains("tab-btn")) return;
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
  e.target.classList.add("active");
  selectedSensor = e.target.dataset.code;
  logLimit = LOG_PAGE_SIZE;
  renderChart();
  renderLogTable();
});

$("logMore").addEventListener("click", () => {
  logLimit += LOG_PAGE_SIZE;
  renderLogTable();
});

populateTimeOptions();

// โหลดข้อมูลครั้งแรกทันที และดึงซ้ำทุก 30 วินาที (พักไว้ตอนซ่อนแท็บ เพื่อไม่เปลืองเครื่อง)
fetchLogs();
setInterval(() => {
  if (!document.hidden) fetchLogs();
}, REFRESH_MS);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) fetchLogs();
});
