#!/usr/bin/env node
'use strict';
/*
 * CarPlay WAN Monitor for BMW MGU / iDrive 7.
 * Read-only release: it DOES NOT change routes, firewall, sysctls, Wi-Fi,
 * DHCP, Router Advertisements, or any BMW service. No passwords or full SSIDs
 * are returned by its HTTP API.
 */
var fs = require('fs');
var http = require('http');
var path = require('path');
var os = require('os');
var child = require('child_process');

var ROOT = __dirname;
var VERSION = '0.1.0';
var CONFIG_PATH = path.join(ROOT, 'config.json');
var DEFAULT_CONFIG = {
  listenAddress: '0.0.0.0', port: 8765, pollIntervalMs: 3000,
  uplinkRouteTable: 110, uplinkService: 'mgu-uplink.service',
  carplayInterfaceCandidates: ['wlan_bridge', 'wlan1', 'wlan0'],
  maxHistorySamples: 60
};
var config = DEFAULT_CONFIG;
try {
  var loaded = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  Object.keys(DEFAULT_CONFIG).forEach(function (k) {
    if (loaded[k] !== undefined) config[k] = loaded[k];
  });
} catch (e) {
  log('WARN', 'Cannot read config.json; using defaults: ' + e.message);
}
config.port = Math.max(1024, Math.min(65535, Number(config.port) || 8765));
config.pollIntervalMs = Math.max(2000, Math.min(30000, Number(config.pollIntervalMs) || 3000));
config.maxHistorySamples = Math.max(10, Math.min(180, Number(config.maxHistorySamples) || 60));

var latest = null;
var history = [];
var previousCounters = {};
var lastPoll = 0;
var dashboard = '';
try { dashboard = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8'); }
catch (e2) { dashboard = '<h1>Dashboard file missing</h1>'; }

function log(level, message) {
  console.log(new Date().toISOString() + ' [' + level + '] ' + message);
}
function command(bin, args, timeout) {
  try {
    var r = child.spawnSync(bin, args || [], {
      encoding: 'utf8', timeout: timeout || 2200,
      maxBuffer: 1024 * 1024, env: process.env
    });
    return {
      ok: !r.error && r.status === 0,
      code: r.status,
      out: (r.stdout || '').trim(),
      err: (r.stderr || (r.error && r.error.message) || '').trim()
    };
  } catch (e) {
    return { ok: false, code: null, out: '', err: e.message };
  }
}
function readText(file) {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch (e) { return ''; }
}
function parseLines(text) { return text ? text.split(/\r?\n/) : []; }
function maskName(s) {
  if (!s) return '';
  if (s.length < 4) return '••••';
  return s.slice(0, 2) + '••••' + s.slice(-1);
}
function isPrivateAddress(addr) {
  var a = String(addr || '').toLowerCase().split('%')[0];
  return a.indexOf('127.') === 0 || a === '::1' || a.indexOf('10.') === 0 || a.indexOf('192.168.') === 0 ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) || a.indexOf('169.254.') === 0 ||
    a.indexOf('fc') === 0 || a.indexOf('fd') === 0 || a.indexOf('fe80:') === 0;
}
function parseInterfaces() {
  var links = command('ip', ['-o', 'link', 'show']);
  var v4 = command('ip', ['-o', '-4', 'addr', 'show']);
  var v6 = command('ip', ['-o', '-6', 'addr', 'show']);
  var map = {};
  parseLines(links.out).forEach(function (line) {
    var m = line.match(/^\d+:\s+([^:@]+)(?:@[^:]+)?:\s+<([^>]*)>/);
    if (!m) return;
    map[m[1]] = { name: m[1], flags: m[2].split(','), ipv4: [], ipv6: [], present: true };
  });
  parseLines(v4.out).forEach(function (line) {
    var m = line.match(/^\d+:\s+(\S+)\s+inet\s+([^ ]+)/);
    if (!m) return;
    var name = m[1].split('@')[0];
    if (!map[name]) map[name] = { name: name, flags: [], ipv4: [], ipv6: [], present: true };
    map[name].ipv4.push(m[2]);
  });
  parseLines(v6.out).forEach(function (line) {
    var m = line.match(/^\d+:\s+(\S+)\s+inet6\s+([^ ]+)/);
    if (!m) return;
    var name = m[1].split('@')[0];
    if (!map[name]) map[name] = { name: name, flags: [], ipv4: [], ipv6: [], present: true };
    map[name].ipv6.push(m[2]);
  });
  return { map: map, errors: [links, v4, v6].filter(function (x) { return !x.ok; }).map(function (x) { return x.err; }) };
}
function wirelessLinks() {
  var devs = command('iw', ['dev']);
  var names = [];
  parseLines(devs.out).forEach(function (line) {
    var m = line.match(/^\s*Interface\s+(\S+)/);
    if (m) names.push(m[1]);
  });
  return names.map(function (name) {
    var l = command('iw', ['dev', name, 'link']);
    var connected = /Connected to\s+([0-9a-f:]+)/i.test(l.out);
    var ssidMatch = l.out.match(/^\s*SSID:\s*(.*)$/m);
    var freqMatch = l.out.match(/^\s*freq:\s*(\d+)/m);
    var signalMatch = l.out.match(/^\s*signal:\s*(-?\d+)/m);
    return {
      name: name,
      connected: connected,
      ssidHint: connected && ssidMatch ? maskName(ssidMatch[1]) : '',
      frequencyMHz: freqMatch ? Number(freqMatch[1]) : null,
      signalDbm: signalMatch ? Number(signalMatch[1]) : null,
      detail: connected ? 'associated' : (l.out.indexOf('Not connected') >= 0 ? 'not-connected' : 'unknown')
    };
  });
}
function routeSummary(table, family) {
  var args = family === 6 ? ['-6', 'route', 'show', 'table', String(table)] : ['-4', 'route', 'show', 'table', String(table)];
  var r = command('ip', args);
  var lines = parseLines(r.out);
  var defaults = lines.filter(function (x) { return /^default\s/.test(x); });
  function fields(line) {
    var dev = line.match(/\bdev\s+(\S+)/);
    var via = line.match(/\bvia\s+(\S+)/);
    var src = line.match(/\bsrc\s+(\S+)/);
    return { line: line, dev: dev ? dev[1] : null, gateway: via ? via[1] : null, source: src ? src[1] : null };
  }
  return { available: r.ok, defaults: defaults.map(fields), routes: lines.slice(0, 30), error: r.err || '' };
}
function serviceState(name) {
  var r = command('systemctl', ['is-active', name]);
  return r.out || (r.err ? 'unknown' : 'inactive');
}
function uplinkStatus() {
  var state = serviceState(config.uplinkService);
  var statusPath = '/run/mgu-uplink/status.json';
  var parsed = null;
  var raw = readText(statusPath);
  if (raw) { try { parsed = JSON.parse(raw); } catch (e) { parsed = null; } }
  var binary = '/var/opt/mgu-uplink/current/mgu-uplink';
  var cli = '';
  if (fs.existsSync(binary)) {
    var s = command(binary, ['status'], 1800);
    cli = (s.out || s.err || '').slice(0, 1200);
  }
  var route4 = routeSummary(config.uplinkRouteTable, 4);
  var route6 = routeSummary(config.uplinkRouteTable, 6);
  var defaults = route4.defaults.concat(route6.defaults);
  var egress = null;
  for (var i = 0; i < defaults.length; i++) { if (defaults[i].dev) { egress = defaults[i].dev; break; } }
  var rawOnline = false;
  if (parsed) {
    var joined = JSON.stringify(parsed).toLowerCase();
    rawOnline = /"online"\s*:\s*true/.test(joined) || /"connected"\s*:\s*true/.test(joined);
  }
  var cliOnline = /\bonline\b/i.test(cli) && !/offline|not online/i.test(cli);
  return {
    service: state,
    statusFilePresent: !!raw,
    statusFileParsed: !!parsed,
    route4: route4,
    route6: route6,
    defaultRoutePresent: defaults.length > 0,
    egressInterface: egress,
    statusReportedOnline: rawOnline || cliOnline,
    reachability: 'not-tested',
    note: 'Una route nella tabella 110 prova la presenza del percorso, non la raggiungibilità Internet end-to-end.'
  };
}
function counters(iface) {
  if (!iface) return null;
  var base = '/sys/class/net/' + iface + '/statistics/';
  var fields = ['rx_bytes', 'tx_bytes', 'rx_packets', 'tx_packets'];
  var out = {};
  for (var i = 0; i < fields.length; i++) {
    var n = Number(readText(base + fields[i]));
    out[fields[i]] = isFinite(n) ? n : null;
  }
  if (out.rx_bytes === null && out.tx_bytes === null) return null;
  return out;
}
function sampleCounters(interfaces) {
  var now = Date.now();
  var current = {};
  interfaces.forEach(function (iface) {
    var c = counters(iface);
    if (!c) return;
    current[iface] = c;
    var p = previousCounters[iface];
    c.rx_bytes_per_sec = p && c.rx_bytes >= p.rx_bytes ? Math.round((c.rx_bytes - p.rx_bytes) * 1000 / Math.max(1, now - p.t)) : 0;
    c.tx_bytes_per_sec = p && c.tx_bytes >= p.tx_bytes ? Math.round((c.tx_bytes - p.tx_bytes) * 1000 / Math.max(1, now - p.t)) : 0;
  });
  Object.keys(current).forEach(function (k) { current[k].t = now; });
  previousCounters = current;
  return current;
}
function collect() {
  var intf = parseInterfaces();
  var wifi = wirelessLinks();
  var routes = routeSummary(config.uplinkRouteTable, 4);
  var routes6 = routeSummary(config.uplinkRouteTable, 6);
  var up = uplinkStatus();
  var names = Object.keys(intf.map);
  var carIf = null;
  for (var i = 0; i < config.carplayInterfaceCandidates.length; i++) {
    if (intf.map[config.carplayInterfaceCandidates[i]]) { carIf = config.carplayInterfaceCandidates[i]; break; }
  }
  if (!carIf) {
    var wlan = names.filter(function (n) { return /^wlan|^wifi/i.test(n); });
    if (wlan.length === 1) carIf = wlan[0];
  }
  var wifiUplink = null;
  if (up.egressInterface) wifiUplink = wifi.filter(function (x) { return x.name === up.egressInterface; })[0] || null;
  if (!wifiUplink) {
    var connected = wifi.filter(function (x) { return x.connected; });
    if (connected.length === 1) wifiUplink = connected[0];
  }
  var ifaceNames = [];
  if (carIf) ifaceNames.push(carIf);
  if (up.egressInterface && ifaceNames.indexOf(up.egressInterface) < 0) ifaceNames.push(up.egressInterface);
  var traffic = sampleCounters(ifaceNames);
  var carObj = carIf ? intf.map[carIf] : null;
  var carUp = !!(carObj && carObj.flags.indexOf('UP') >= 0);
  var addresses = [];
  names.forEach(function (name) {
    var x = intf.map[name];
    x.ipv4.forEach(function (a) { addresses.push({ interface: name, address: a }); });
    x.ipv6.forEach(function (a) { addresses.push({ interface: name, address: a }); });
  });
  var now = new Date().toISOString();
  var trafficSeries = {
    time: now,
    carplayRx: carIf && traffic[carIf] ? traffic[carIf].rx_bytes_per_sec : 0,
    carplayTx: carIf && traffic[carIf] ? traffic[carIf].tx_bytes_per_sec : 0,
    uplinkRx: up.egressInterface && traffic[up.egressInterface] ? traffic[up.egressInterface].rx_bytes_per_sec : 0,
    uplinkTx: up.egressInterface && traffic[up.egressInterface] ? traffic[up.egressInterface].tx_bytes_per_sec : 0
  };
  history.push(trafficSeries);
  if (history.length > config.maxHistorySamples) history.shift();
  var result = {
    product: 'MGU CarPlay WAN Monitor', version: VERSION, mode: 'monitor-only',
    timestamp: now, hostname: os.hostname(),
    service: { state: 'active', dashboardPort: config.port, pollIntervalMs: config.pollIntervalMs },
    uplink: {
      service: up.service,
      wifiAssociated: !!(wifiUplink && wifiUplink.connected),
      wifiInterface: wifiUplink ? wifiUplink.name : null,
      ssidHint: wifiUplink ? wifiUplink.ssidHint : '',
      signalDbm: wifiUplink ? wifiUplink.signalDbm : null,
      frequencyMHz: wifiUplink ? wifiUplink.frequencyMHz : null,
      egressInterface: up.egressInterface,
      routeTable: config.uplinkRouteTable,
      ipv4DefaultRoute: up.route4.defaults,
      ipv6DefaultRoute: up.route6.defaults,
      defaultRoutePresent: up.defaultRoutePresent,
      statusReportedOnline: up.statusReportedOnline,
      reachability: up.reachability,
      note: up.note
    },
    carplay: {
      interface: carIf,
      interfaceDetected: !!carObj,
      detectionConfidence: carIf === 'wlan_bridge' ? 'candidate-name-only' : (carIf ? 'heuristic' : 'unknown'),
      interfaceUp: carUp,
      ipv4: carObj ? carObj.ipv4 : [],
      ipv6: carObj ? carObj.ipv6 : [],
      trafficCounters: carIf && traffic[carIf] ? traffic[carIf] : null,
      note: 'L’interfaccia è solo un candidato: non è stata ancora confermata come segmento Wi-Fi CarPlay su questa specifica MGU.'
    },
    forwarding: {
      enabled: false,
      state: 'disabled-by-design',
      verified: false,
      note: 'Questa versione non inoltra pacchetti e non modifica routing, firewall o Router Advertisement.'
    },
    traffic: traffic,
    trafficSeries: history.slice(),
    interfaces: intf.map,
    wireless: wifi,
    addresses: addresses,
    checks: {
      uplinkServiceActive: up.service === 'active',
      uplinkRoutePresent: up.defaultRoutePresent,
      wifiAssociationDetected: !!(wifiUplink && wifiUplink.connected),
      carplayInterfaceCandidateFound: !!carObj,
      carplayInterfaceUp: carUp,
      endToEndInternetTest: 'not-performed',
      internetForwardingToPhone: 'not-enabled'
    },
    warnings: [
      'Monitor-only: nessuna modifica alla rete della BMW.',
      'La presenza di una route non prova che Internet sia raggiungibile.',
      'I contatori di interfaccia non dimostrano che i byte siano stati inoltrati da CarPlay a Internet.',
      'Il bridge NAT/IPv6 non è attivato in questa versione.'
    ],
    commandErrors: intf.errors
  };
  return result;
}
function safeDiagnostics() {
  var lines = [];
  lines.push('MGU CarPlay WAN Monitor ' + VERSION);
  lines.push('Timestamp: ' + (latest ? latest.timestamp : new Date().toISOString()));
  lines.push('Mode: monitor-only (no network changes)');
  lines.push('mgu-uplink: ' + (latest ? latest.uplink.service : 'unknown'));
  lines.push('Wi-Fi uplink interface: ' + (latest ? latest.uplink.wifiInterface : 'unknown'));
  lines.push('Wi-Fi SSID hint: ' + (latest ? (latest.uplink.ssidHint || 'not available') : 'unknown'));
  lines.push('Uplink egress: ' + (latest ? latest.uplink.egressInterface : 'unknown'));
  lines.push('CarPlay candidate: ' + (latest ? latest.carplay.interface : 'unknown'));
  lines.push('CarPlay candidate confidence: ' + (latest ? latest.carplay.detectionConfidence : 'unknown'));
  lines.push('Forwarding: disabled');
  lines.push('');
  lines.push('IPv4 routes table ' + config.uplinkRouteTable + ':');
  lines.push(command('ip', ['-4', 'route', 'show', 'table', String(config.uplinkRouteTable)]).out || '(none)');
  lines.push('');
  lines.push('IPv6 routes table ' + config.uplinkRouteTable + ':');
  lines.push(command('ip', ['-6', 'route', 'show', 'table', String(config.uplinkRouteTable)]).out || '(none)');
  lines.push('');
  lines.push('IP rules:');
  lines.push(command('ip', ['rule', 'show']).out || '(none)');
  lines.push('');
  lines.push('Interfaces:');
  if (latest) Object.keys(latest.interfaces).forEach(function (k) {
    var x = latest.interfaces[k];
    lines.push(k + ' flags=' + x.flags.join(',') + ' IPv4=' + x.ipv4.join(',') + ' IPv6=' + x.ipv6.join(','));
  });
  lines.push('');
  lines.push('Traffic counters are read from /sys/class/net/*/statistics.');
  lines.push('No SSID, BSSID, password, VIN or raw mgu-uplink status file is exported.');
  return lines.join('\n');
}
function send(res, code, type, body) {
  res.writeHead(code, {
    'Content-Type': type,
    'Cache-Control': 'no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:"
  });
  res.end(body);
}
function httpHandler(req, res) {
  var remote = (req.socket && req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (!isPrivateAddress(remote)) return send(res, 403, 'text/plain; charset=utf-8', 'Local network only');
  var url = (req.url || '/').split('?')[0];
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain; charset=utf-8', 'Read-only monitor');
  if (url === '/' || url === '/index.html') return send(res, 200, 'text/html; charset=utf-8', dashboard);
  if (url === '/api/status') return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(latest || collect()));
  if (url === '/api/diagnostics.txt') return send(res, 200, 'text/plain; charset=utf-8', safeDiagnostics());
  if (url === '/healthz') return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, mode: 'monitor-only', version: VERSION }));
  return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
}

function poll() {
  try {
    latest = collect();
    lastPoll = Date.now();
  } catch (e) {
    log('ERROR', 'poll failed: ' + e.stack);
  }
}

var server = http.createServer(httpHandler);
server.on('error', function (e) { log('ERROR', 'HTTP server error: ' + e.message); });
server.listen(config.port, config.listenAddress, function () {
  log('INFO', 'dashboard listening on ' + config.listenAddress + ':' + config.port);
  log('INFO', 'read-only monitor started; bridge/forwarding remains disabled');
  poll();
  setInterval(poll, config.pollIntervalMs);
});
process.on('SIGTERM', function () { log('INFO', 'stopping'); server.close(function () { process.exit(0); }); });
process.on('SIGINT', function () { log('INFO', 'stopping'); server.close(function () { process.exit(0); }); });
