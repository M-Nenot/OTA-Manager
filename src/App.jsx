import { useState, useEffect, useRef, useCallback, useMemo } from "react";

// ── Utilities ──────────────────────────────────────────────────────────────────

const DEFAULT_SETTINGS = { username: "admin", password: "esp32ota", pollInterval: 15, rebootWait: 8 };

function deviceUrl(device, path) {
  const proto = device.protocol || "http";
  const port  = device.port || 80;
  // Route through Vite proxy → same-origin → no CORS restrictions
  return `/proxy/${proto}/${device.ip}/${port}${path}`;
}

// Semver-aware equality: "1.0" == "1.0.0", "v1.2.3" == "1.2.3"
function semverEq(a = "", b = "") {
  const norm = v => v.replace(/^v/, "").split(".").map(Number);
  const pa = norm(a), pb = norm(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return false;
  return true;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── Sub-components ─────────────────────────────────────────────────────────────

function StatusPill({ status }) {
  const map = {
    online:   { label: "online",   cls: "pill-ok"   },
    outdated: { label: "update",   cls: "pill-warn"  },
    offline:  { label: "offline",  cls: "pill-off"   },
    flashing: { label: "flashing", cls: "pill-busy"  },
    checking: { label: "...",      cls: "pill-muted" },
  };
  const { label, cls } = map[status] || map.offline;
  return <span className={`pill ${cls}`}>{label}</span>;
}

function LogLine({ line }) {
  const cls = line.type === "ok" ? "log-ok"
            : line.type === "err" ? "log-err"
            : line.type === "info" ? "log-info" : "";
  return <div className={`log-line ${cls}`}>{line.text}</div>;
}

function DeviceCard({ device, selected, onSelect }) {
  const proto   = device.protocol || "http";
  const port    = device.port || 80;
  const portStr = (proto === "http" && port === 80) || (proto === "https" && port === 443) ? "" : `:${port}`;
  const protoStr = proto === "https" ? "https://" : "";

  return (
    <div
      className={`device-card ${selected ? "device-card--selected" : ""}`}
      onClick={() => onSelect(device)}
    >
      <div className="device-card__top">
        <div>
          <div className="device-name">{device.name}</div>
          <div className="device-ip">{protoStr}{device.ip}{portStr}</div>
        </div>
        <StatusPill status={device.status || "checking"} />
      </div>
      <div className="device-versions">
        <span>current <code>{device.currentVersion || "—"}</code></span>
        <span>latest  <code>{device.latestVersion  || "—"}</code></span>
      </div>
      {device.flashing && (
        <div className="progress-bar">
          <div className="progress-fill" style={{ width: `${device.progress || 0}%` }} />
        </div>
      )}
    </div>
  );
}

function ConfirmModal({ device, file, onConfirm, onCancel }) {
  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-title">Confirm Flash</div>
        <div className="modal-body">
          <p>You are about to flash:</p>
          <div className="modal-file">
            {file.name} <span className="modal-size">({Math.round(file.size / 1024)} KB)</span>
          </div>
          <p className="modal-to">to device</p>
          <div className="modal-device">
            <strong>{device.name}</strong>
            <span className="device-ip">{device.ip}</span>
          </div>
          <p className="modal-warn">The device will reboot. Existing firmware will be replaced.</p>
        </div>
        <div className="modal-actions">
          <button className="btn-secondary" onClick={onCancel}>Cancel</button>
          <button className="btn-confirm" onClick={onConfirm}>Flash firmware</button>
        </div>
      </div>
    </div>
  );
}

// ── Main App ───────────────────────────────────────────────────────────────────

export default function App() {
  // ── State (persisted to localStorage) ──
  const [devices, setDevices] = useState(() => {
    try { return (JSON.parse(localStorage.getItem("ota_devices")) || []).map(d => ({ ...d, status: "checking" })); }
    catch { return []; }
  });
  const [settings, setSettings] = useState(() => {
    try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem("ota_settings")) }; }
    catch { return DEFAULT_SETTINGS; }
  });
  const [latestVer, setLatestVer] = useState(() => localStorage.getItem("ota_latest_ver") || "1.0.0");

  // ── UI state ──
  const [selected,      setSelected]      = useState(null);
  const [binFile,       setBinFile]        = useState(null);
  const [logs,          setLogs]           = useState([{ text: "Ready.", type: "muted" }]);
  const [addName,       setAddName]        = useState("");
  const [addIp,         setAddIp]          = useState("");
  const [addPort,       setAddPort]        = useState("80");
  const [addProtocol,   setAddProtocol]    = useState("http");
  const [editingId,     setEditingId]      = useState(null);
  const [editFields,    setEditFields]     = useState({});
  const [confirmTarget, setConfirmTarget]  = useState(null);
  const [showSettings,  setShowSettings]   = useState(false);
  const [batchFlashing, setBatchFlashing]  = useState(false);

  const logRef  = useRef(null);
  const fileRef = useRef(null);

  const auth = useMemo(
    () => btoa(`${settings.username}:${settings.password}`),
    [settings.username, settings.password]
  );

  // ── Persistence ──
  useEffect(() => {
    const slim = devices.map(({ id, name, ip, port, protocol }) => ({ id, name, ip, port, protocol }));
    localStorage.setItem("ota_devices", JSON.stringify(slim));
  }, [devices]);
  useEffect(() => { localStorage.setItem("ota_settings", JSON.stringify(settings)); }, [settings]);
  useEffect(() => { localStorage.setItem("ota_latest_ver", latestVer); }, [latestVer]);

  // ── Log ──
  const log = useCallback((text, type = "muted") => {
    const ts = new Date().toLocaleTimeString("en-GB", { hour12: false });
    setLogs(prev => [...prev.slice(-199), { text: `[${ts}] ${text}`, type }]);
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs]);

  // ── Poll device version ──
  // silent=true → background poll, no error logs, no status flicker during reboot
  const pollDevice = useCallback(async (device, { silent = false } = {}) => {
    try {
      const r = await fetch(deviceUrl(device, "/api/version"), {
        headers: { Authorization: `Basic ${auth}` },
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const data = await r.json();
      const ver  = data.version;
      if (!ver) throw new Error(`missing "version" in response: ${JSON.stringify(data)}`);
      const status = semverEq(ver, latestVer) ? "online" : "outdated";
      setDevices(prev => prev.map(d =>
        d.id === device.id ? { ...d, currentVersion: ver, latestVersion: latestVer, status } : d
      ));
      return { status, version: ver };
    } catch (err) {
      if (!silent) log(`[${device.name}] Poll failed: ${err.message}`, "err");
      // Don't overwrite status if device is rebooting — avoids offline flicker
      setDevices(prev => prev.map(d =>
        d.id === device.id && !d.rebooting
          ? { ...d, status: "offline", currentVersion: null }
          : d
      ));
      return { status: "offline", version: null };
    }
  }, [auth, latestVer, log]);

  useEffect(() => {
    devices.forEach(d => pollDevice(d, { silent: true }));
    const id = setInterval(() => devices.forEach(d => pollDevice(d, { silent: true })), settings.pollInterval * 1000);
    return () => clearInterval(id);
  }, [pollDevice, settings.pollInterval]);

  // ── Add / remove / edit devices ──
  const addDevice = () => {
    if (!addIp.trim()) return;
    const newDev = {
      id: Date.now(),
      name: addName.trim() || addIp.trim(),
      ip: addIp.trim(),
      port: parseInt(addPort) || 80,
      protocol: addProtocol,
      status: "checking",
    };
    setDevices(prev => [...prev, newDev]);
    pollDevice(newDev);
    setAddName(""); setAddIp(""); setAddPort("80"); setAddProtocol("http");
    log(`Added: ${newDev.name} (${newDev.ip})`, "info");
  };

  const removeDevice = (id) => {
    setDevices(prev => prev.filter(d => d.id !== id));
    if (selected?.id === id)  setSelected(null);
    if (editingId   === id)   setEditingId(null);
  };

  const startEdit = (device) => {
    setEditingId(device.id);
    setEditFields({
      name:     device.name,
      ip:       device.ip,
      port:     String(device.port || 80),
      protocol: device.protocol || "http",
    });
  };

  const saveEdit = (id) => {
    const port = parseInt(editFields.port) || 80;
    setDevices(prev => prev.map(d =>
      d.id === id
        ? { ...d, name: editFields.name || d.name, ip: editFields.ip || d.ip,
            port, protocol: editFields.protocol, status: "checking" }
        : d
    ));
    setEditingId(null);
    // Poll updated values immediately
    const base = devices.find(d => d.id === id);
    if (base) pollDevice({ ...base, ...editFields, port });
    log(`Updated: ${editFields.name}`, "info");
  };

  // ── File handling ──
  const handleFile = (f) => {
    if (!f || !f.name.endsWith(".bin")) { log("Select a valid .bin file.", "err"); return; }
    const sizeMB = f.size / (1024 * 1024);
    if (sizeMB > 1.5)
      log(`Warning: ${f.name} is ${sizeMB.toFixed(1)} MB — may exceed OTA partition (1.5 MB).`, "err");
    setBinFile(f);
    log(`Loaded: ${f.name} (${Math.round(f.size / 1024)} KB)`, "info");
  };

  // ── Upload firmware (XHR, returns promise) ──
  const uploadFirmware = useCallback((device, file) => new Promise(resolve => {
    const fd = new FormData();
    fd.append("update", file, file.name);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", deviceUrl(device, "/api/update"));
    xhr.setRequestHeader("Authorization", `Basic ${auth}`);

    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.round(e.loaded / e.total * 100);
      setDevices(prev => prev.map(d => d.id === device.id ? { ...d, progress: pct } : d));
      log(`[${device.name}] Uploading... ${pct}% (${Math.round(e.loaded / 1024)}/${Math.round(e.total / 1024)} KB)`, "info");
    };

    xhr.onload = () => {
      if (xhr.status === 200) {
        setDevices(prev => prev.map(d =>
          d.id === device.id ? { ...d, flashing: false, progress: 100, status: "checking" } : d
        ));
        resolve(true);
      } else {
        log(`[${device.name}] Flash failed: ${xhr.responseText}`, "err");
        setDevices(prev => prev.map(d => d.id === device.id ? { ...d, flashing: false, progress: 0 } : d));
        resolve(false);
      }
    };

    xhr.onerror = () => {
      log(`[${device.name}] Network error during flash.`, "err");
      setDevices(prev => prev.map(d => d.id === device.id ? { ...d, flashing: false, progress: 0 } : d));
      resolve(false);
    };

    xhr.send(fd);
  }), [auth, log]);

  // ── Flash a single device (upload + reboot wait + verify) ──
  const doFlash = useCallback(async (device, file) => {
    log(`Flashing ${device.name} (${device.ip})...`, "info");
    setDevices(prev => prev.map(d => d.id === device.id ? { ...d, flashing: true, progress: 0 } : d));

    const ok = await uploadFirmware(device, file);
    if (!ok) return;

    log(`Upload complete. Device is rebooting...`, "info");
    setDevices(prev => prev.map(d => d.id === device.id ? { ...d, rebooting: true } : d));
    for (let i = settings.rebootWait; i > 0; i--) {
      await sleep(1000);
      log(`Waiting for reboot... ${i}s`, "muted");
    }
    setDevices(prev => prev.map(d => d.id === device.id ? { ...d, rebooting: false } : d));

    log(`Polling ${device.name}...`, "info");
    const { status, version } = await pollDevice(device);
    if (status === "online")   log(`${device.name} updated to v${version} — version verified.`, "ok");
    else if (status === "outdated") log(`${device.name} rebooted but still on v${version} (expected v${latestVer}). Check firmware version string.`, "err");
    else                            log(`${device.name} did not respond after reboot.`, "err");
  }, [uploadFirmware, pollDevice, settings.rebootWait, log]);

  // ── Flash button → open confirm modal ──
  const requestFlash = () => {
    if (!selected || !binFile) return;
    if (selected.status === "offline")  { log("Device is offline.",                      "err"); return; }
    if (selected.status === "checking") { log("Device status unknown — wait for poll.",  "err"); return; }
    setConfirmTarget(selected);
  };

  const confirmFlashAction = () => {
    const device = confirmTarget;
    setConfirmTarget(null);
    doFlash(device, binFile);
  };

  // ── Batch flash: all outdated devices sequentially ──
  const flashAllOutdated = async () => {
    if (!binFile || batchFlashing) return;
    const targets = devices.filter(d => d.status === "outdated");
    if (targets.length === 0) return;
    setBatchFlashing(true);
    log(`Batch flash: ${targets.length} device(s) queued.`, "info");
    for (const device of targets) await doFlash(device, binFile);
    log("Batch flash complete.", "ok");
    setBatchFlashing(false);
  };

  // ── Ping (actual reachability check with 3s timeout) ──
  const pingDevice = async () => {
    if (!selected) return;
    log(`Pinging ${selected.ip}...`, "info");
    try {
      const t0 = Date.now();
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 10000);
      const r = await fetch(deviceUrl(selected, "/api/version"), {
        headers: { Authorization: `Basic ${auth}` },
        signal: controller.signal,
      });
      clearTimeout(tid);
      const ms = Date.now() - t0;
      log(`${selected.ip} responded — HTTP ${r.status} in ${ms}ms`, r.ok ? "ok" : "err");
      await pollDevice(selected); // update device status card
    } catch {
      log(`No response from ${selected.ip} (10s timeout).`, "err");
      setDevices(prev => prev.map(d => d.id === selected.id ? { ...d, status: "offline" } : d));
    }
  };

  // ── Read sensor ──
  const checkSensor = async () => {
    if (!selected) return;
    try {
      const r = await fetch(deviceUrl(selected, "/api/status"), {
        headers: { Authorization: `Basic ${auth}` },
      });
      const { sensor: s } = await r.json();
      log(`Obj=${s.raw_obj} Amb=${s.raw_amb} Comp=${s.comp_obj} | P=${s.flags.presence} M=${s.flags.motion}`, "ok");
    } catch {
      log("Could not read sensor data.", "err");
    }
  };

  const updateSetting = (key, val) => setSettings(prev => ({ ...prev, [key]: val }));

  const outdatedCount = devices.filter(d => d.status === "outdated").length;
  const onlineCount   = devices.filter(d => d.status !== "offline" && d.status !== "checking").length;

  return (
    <div className="app">
      {confirmTarget && (
        <ConfirmModal
          device={confirmTarget}
          file={binFile}
          onConfirm={confirmFlashAction}
          onCancel={() => setConfirmTarget(null)}
        />
      )}

      <header className="header">
        <div className="header__left">
          <div className="logo-mark" />
          <div>
            <h1>OTA manager</h1>
            <p>Local network · {devices.length} device{devices.length !== 1 ? "s" : ""}</p>
          </div>
        </div>
        <div className="stats">
          <div className="stat"><span className="stat__val">{devices.length}</span><span className="stat__lbl">total</span></div>
          <div className="stat"><span className="stat__val stat__val--ok">{onlineCount}</span><span className="stat__lbl">online</span></div>
          <div className="stat"><span className="stat__val stat__val--warn">{outdatedCount}</span><span className="stat__lbl">need update</span></div>
        </div>
      </header>

      <div className="layout">
        {/* ── LEFT: device list ── */}
        <aside className="sidebar">
          <div className="section-label">Devices</div>

          <div className="device-list">
            {devices.map(d => (
              <div key={d.id}>
                {editingId === d.id ? (
                  <div className="device-edit">
                    <input
                      value={editFields.name}
                      placeholder="Name"
                      onChange={e => setEditFields(f => ({ ...f, name: e.target.value }))}
                    />
                    <div className="edit-row">
                      <select
                        value={editFields.protocol}
                        onChange={e => setEditFields(f => ({ ...f, protocol: e.target.value }))}
                      >
                        <option value="http">http</option>
                        <option value="https">https</option>
                      </select>
                      <input
                        value={editFields.ip}
                        placeholder="IP address"
                        onChange={e => setEditFields(f => ({ ...f, ip: e.target.value }))}
                      />
                      <input
                        value={editFields.port}
                        placeholder="Port"
                        style={{ width: "54px" }}
                        onChange={e => setEditFields(f => ({ ...f, port: e.target.value }))}
                      />
                    </div>
                    <div className="edit-actions">
                      <button className="btn-secondary" style={{ flex: 1 }} onClick={() => saveEdit(d.id)}>Save</button>
                      <button className="btn-secondary" onClick={() => setEditingId(null)}>✕</button>
                    </div>
                  </div>
                ) : (
                  <div className="device-row">
                    <DeviceCard
                      device={d}
                      selected={selected?.id === d.id}
                      onSelect={setSelected}
                    />
                    <div className="device-btns">
                      <button className="icon-btn" onClick={() => startEdit(d)} title="Edit">✎</button>
                      <button className="icon-btn icon-btn--danger" onClick={() => removeDevice(d.id)} title="Remove">×</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Add device */}
          <div className="add-device">
            <div className="section-label" style={{ marginTop: "1.5rem" }}>Add device</div>
            <input
              placeholder="Name (optional)"
              value={addName}
              onChange={e => setAddName(e.target.value)}
            />
            <div className="add-row">
              <select
                value={addProtocol}
                onChange={e => setAddProtocol(e.target.value)}
                className="proto-select"
              >
                <option value="http">http</option>
                <option value="https">https</option>
              </select>
              <input
                placeholder="IP address"
                value={addIp}
                onChange={e => setAddIp(e.target.value)}
                onKeyDown={e => e.key === "Enter" && addDevice()}
              />
              <input
                placeholder="Port"
                value={addPort}
                style={{ width: "54px" }}
                onChange={e => setAddPort(e.target.value)}
                onKeyDown={e => e.key === "Enter" && addDevice()}
              />
            </div>
            <button className="btn-secondary" onClick={addDevice}>Add</button>
          </div>

          {/* Settings */}
          <div className="settings-section">
            <button className="settings-toggle" onClick={() => setShowSettings(s => !s)}>
              Settings {showSettings ? "▲" : "▼"}
            </button>
            {showSettings && (
              <div className="settings-panel">
                <div className="settings-row">
                  <label>Username</label>
                  <input value={settings.username} onChange={e => updateSetting("username", e.target.value)} />
                </div>
                <div className="settings-row">
                  <label>Password</label>
                  <input type="password" value={settings.password} onChange={e => updateSetting("password", e.target.value)} />
                </div>
                <div className="settings-row">
                  <label>Poll interval (s)</label>
                  <input
                    type="number" min="5" max="300"
                    value={settings.pollInterval}
                    style={{ width: "64px" }}
                    onChange={e => updateSetting("pollInterval", parseInt(e.target.value) || 15)}
                  />
                </div>
                <div className="settings-row">
                  <label>Reboot wait (s)</label>
                  <input
                    type="number" min="3" max="60"
                    value={settings.rebootWait}
                    style={{ width: "64px" }}
                    onChange={e => updateSetting("rebootWait", parseInt(e.target.value) || 8)}
                  />
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* ── RIGHT: flash panel ── */}
        <main className="panel">
          <div className="section-label">Flash firmware</div>

          <div className="card">
            <div className="field-label">Target device</div>
            <div className="target-info">
              {selected
                ? <><strong>{selected.name}</strong> <span className="device-ip">{selected.ip}</span></>
                : <span className="placeholder">Select a device on the left</span>}
            </div>
          </div>

          <div className="card">
            <div className="field-label">Latest version tag</div>
            <input
              value={latestVer}
              onChange={e => setLatestVer(e.target.value)}
              style={{ fontFamily: "monospace", width: "120px" }}
            />
            <p className="hint">Devices reporting a different version will appear as "update available".</p>
          </div>

          <div className="card">
            <div className="field-label">Firmware file (.bin)</div>
            <div
              className={`drop-zone ${binFile ? "drop-zone--loaded" : ""}`}
              onClick={() => fileRef.current?.click()}
              onDragOver={e => e.preventDefault()}
              onDrop={e => { e.preventDefault(); handleFile(e.dataTransfer.files[0]); }}
            >
              {binFile
                ? <><span className="drop-filename">{binFile.name}</span><span className="drop-size">{Math.round(binFile.size / 1024)} KB</span></>
                : <span className="drop-placeholder">Drop .bin here or click to browse</span>}
            </div>
            <input ref={fileRef} type="file" accept=".bin" style={{ display: "none" }}
              onChange={e => handleFile(e.target.files[0])} />
          </div>

          <button
            className="btn-flash"
            onClick={requestFlash}
            disabled={
              !selected || !binFile ||
              selected?.status === "offline" ||
              selected?.status === "checking" ||
              selected?.flashing || batchFlashing
            }
          >
            {selected?.flashing ? `Flashing ${selected.progress || 0}%...` : "Flash firmware"}
          </button>

          {binFile && outdatedCount > 0 && (
            <button className="btn-batch" onClick={flashAllOutdated} disabled={batchFlashing || !!selected?.flashing}>
              {batchFlashing ? "Batch flashing..." : `Flash all outdated (${outdatedCount})`}
            </button>
          )}

          <div className="action-row">
            <button className="btn-secondary" onClick={pingDevice} disabled={!selected}>Ping</button>
            <button className="btn-secondary" onClick={checkSensor} disabled={!selected}>Read sensor</button>
            <button className="btn-secondary" onClick={() => selected && pollDevice(selected)} disabled={!selected}>Check version</button>
          </div>

          <div className="section-label" style={{ marginTop: "1.5rem" }}>Log</div>
          <div className="log" ref={logRef}>
            {logs.map((l, i) => <LogLine key={i} line={l} />)}
          </div>
        </main>
      </div>
    </div>
  );
}
