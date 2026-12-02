const API_URL = "https://script.google.com/macros/s/AKfycbzOBA9mcSagHYs-vfRofrS-apDXRKHoSGQ1cTV-dU7-OKymYPrThAeB37MWcvpCtO2v0A/exec";

const SET_TEMP = 90.0;
const UPPER_LIMIT = 90.5;
const LOWER_LIMIT = 89.5;
const SENSORS = ["T111", "T112", "T113", "T114"];

let logs = [];
let selectedSensor = "ALL";
let selectedDate = "";
let chartInstance = null;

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

function getRecordKey(row) {
  return `${formatDate(row.Date)} ${formatTime(row.Time)}`;
}

function getRecordTimestamp(row) {
  const date = formatDate(row.Date);
  const time = formatTime(row.Time);
  return `${date} ${time}`;
}

function getAvailableDates() {
  return [...new Set(logs.map((row) => formatDate(row.Date)))]
    .sort((a, b) => a.localeCompare(b));
}

function renderDateFilter() {
  const dateFilter = document.getElementById("dateFilter");
  const dates = getAvailableDates();
  if (!dates.length) return;

  if (!selectedDate || !dates.includes(selectedDate)) {
    selectedDate = dates[dates.length - 1];
  }

  dateFilter.innerHTML = dates
    .slice()
    .reverse()
    .map((date) => `<option value="${date}" ${date === selectedDate ? "selected" : ""}>${date}</option>`)
    .join("");
}

function setSyncStatus(state, text) {
  const el = document.getElementById("syncStatus");
  if (!el) return;
  el.className = `badge-sync ${state}`;
  el.textContent = text;
}

async function fetchLogs() {
  setSyncStatus("syncing", "กำลังอัปเดต...");
  try {
    const res = await fetch(API_URL);
    const json = await res.json();
    if (json.status === "ok" && Array.isArray(json.data) && json.data.length > 0) {
      logs = json.data
        .map((row) => ({ ...row, Value: Number(row.Value) }))
        .filter((row) => Number.isFinite(row.Value) && row.TempCode)
        .slice(-100);
      renderCards();
      renderDateFilter();
      renderChart();
      renderTables();
      setSyncStatus("ok", "อัปเดตล่าสุดสำเร็จ");
    } else {
      setSyncStatus("error", "ไม่พบข้อมูลใหม่");
    }
  } catch (err) {
    console.error("ดึงข้อมูลไม่สำเร็จ:", err);
    setSyncStatus("error", "เชื่อมต่อไม่สำเร็จ");
  }
}

function renderCards() {
  const container = document.getElementById("sensorCards");
  container.innerHTML = "";

  SENSORS.forEach((code) => {
    const items = logs
      .filter((r) => r.TempCode === code)
      .sort((a, b) => getRecordTimestamp(a).localeCompare(getRecordTimestamp(b)));
    if (items.length === 0) return;

    const latest = items[items.length - 1];
    const ok = isNormal(latest.Value);
    const rawDiff = Number((latest.Value - SET_TEMP).toFixed(1));
    const sign = rawDiff > 0 ? `+${rawDiff.toFixed(1)}` : rawDiff.toFixed(1);

    container.innerHTML += `
      <div class="sensor-card ${ok ? "" : "alert"}">
        <div class="sensor-top">
          <span class="sensor-code">${code}</span>
          <span class="status-pill ${ok ? "normal" : "alert"}">${ok ? "Normal" : "Out of Range"}</span>
        </div>
        <div class="temp-main">${latest.Value.toFixed(1)} °C</div>
        <div class="temp-sub">Set: ${SET_TEMP.toFixed(1)} °C | เบี่ยงเบน: ${sign} °C</div>
      </div>
    `;
  });

  const lastRow = [...logs].sort((a, b) =>
    getRecordTimestamp(a).localeCompare(getRecordTimestamp(b))
  ).at(-1);
  if (lastRow) {
    document.getElementById("lastUpdate").textContent =
      `อัปเดตล่าสุด: ${formatDate(lastRow.Date)} ${formatTime(lastRow.Time)}`;
  }
}

function renderChart() {
  const rowsForDate = logs.filter((row) => formatDate(row.Date) === selectedDate);
  const times = [...new Set(rowsForDate.map((row) => formatTime(row.Time)))]
    .sort((a, b) => a.localeCompare(b));
  const colors = {
    T111: "#0f62fe",
    T112: "#8a3ffc",
    T113: "#007d79",
    T114: "#d97706"
  };

  const activeSensors = selectedSensor === "ALL" ? SENSORS : [selectedSensor];
  const datasets = activeSensors.map((code) => ({
    label: `${code} (Act)`,
    data: times.map((time) => {
      const found = rowsForDate.find((r) =>
        formatTime(r.Time) === time && r.TempCode === code
      );
      return found ? found.Value : null;
    }),
    borderColor: colors[code],
    backgroundColor: colors[code],
    borderWidth: 2.2,
    tension: 0.25
  }));

  datasets.push(
    {
      label: "Upper Limit (90.5 °C)",
      data: times.map(() => UPPER_LIMIT),
      borderColor: "#dc2626",
      borderDash: [6, 6],
      borderWidth: 1.5,
      pointRadius: 0
    },
    {
      label: "Set Temp (90.0 °C)",
      data: times.map(() => SET_TEMP),
      borderColor: "#16a34a",
      borderWidth: 1.5,
      pointRadius: 0
    },
    {
      label: "Lower Limit (89.5 °C)",
      data: times.map(() => LOWER_LIMIT),
      borderColor: "#ea580c",
      borderDash: [6, 6],
      borderWidth: 1.5,
      pointRadius: 0
    }
  );

  const ctx = document.getElementById("tempChart").getContext("2d");
  if (chartInstance) chartInstance.destroy();

  chartInstance = new Chart(ctx, {
    type: "line",
    data: {
      labels: times,
      datasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: {
          min: 89.0,
          max: 91.0,
          title: { display: true, text: "อุณหภูมิ (°C)" }
        }
      }
    }
  });
}

function renderSummaryTable() {
  const summaryBody = document.getElementById("summaryTableBody");
  summaryBody.innerHTML = "";

  SENSORS.forEach((code) => {
    const vals = logs.filter((r) => r.TempCode === code).map((r) => r.Value);
    if (vals.length === 0) return;

    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const ok = isNormal(avg);

    summaryBody.innerHTML += `
      <tr>
        <td><strong>${code}</strong></td>
        <td>${SET_TEMP.toFixed(1)} °C</td>
        <td>${avg.toFixed(2)} °C</td>
        <td>${min.toFixed(1)} °C</td>
        <td>${max.toFixed(1)} °C</td>
        <td><span class="status-pill ${ok ? "normal" : "alert"}">${ok ? "Normal" : "Check"}</span></td>
      </tr>
    `;
  });
}

function renderLogTable() {
  const logBody = document.getElementById("logTableBody");
  logBody.innerHTML = "";

  const filtered = logs
    .filter((r) => !selectedDate || formatDate(r.Date) === selectedDate)
    .filter((r) => selectedSensor === "ALL" || r.TempCode === selectedSensor)
    .reverse();

  filtered.forEach((row) => {
    const ok = isNormal(row.Value);
    logBody.innerHTML += `
      <tr>
        <td>${formatDate(row.Date)}</td>
        <td>${formatTime(row.Time)}</td>
        <td><strong>${row.TempCode}</strong></td>
        <td>${row.Value.toFixed(1)}</td>
        <td>${row.Unit}</td>
        <td><span class="status-pill ${ok ? "normal" : "alert"}">${ok ? "Normal" : "Alert"}</span></td>
      </tr>
    `;
  });
}

function renderTables() {
  renderSummaryTable();
  renderLogTable();
}

document.getElementById("sensorTabs").addEventListener("click", (e) => {
  if (!e.target.classList.contains("tab-btn")) return;
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
  e.target.classList.add("active");
  selectedSensor = e.target.dataset.code;
  renderChart();
  renderLogTable();
});

document.getElementById("dateFilter").addEventListener("change", (e) => {
  selectedDate = e.target.value;
  renderChart();
  renderLogTable();
});

// โหลดข้อมูลครั้งแรกทันที และดึงซ้ำทุก 30 วินาที
fetchLogs();
setInterval(fetchLogs, 30000);