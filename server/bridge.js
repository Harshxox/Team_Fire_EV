const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');
const { WebSocketServer } = require('ws');

// --- Configuration ---
const BAUD_RATE = 115200;
const WS_PORT = 8080;
const TIMEOUT_MS = 3000;
const SCAN_INTERVAL = 2000;

// --- State ---
let port = null;
let parser = null;
let lastDataTime = 0;
let isHardwareConnected = false;
let historyBuffer = [];

// WebSocket Server
const wss = new WebSocketServer({ port: WS_PORT });
console.log(`🚀 WebSocket Server started on ws://localhost:${WS_PORT}`);

// Zero State Template
const getZeroState = (status = "Hardware Disconnected") => ({
    soc: 0,
    soh: 0,
    voltage: 0,
    current: 0,
    power: 0,
    temps: [0, 0, 0, 0, 0, 0],
    ambient: 0,
    risk: "N/A",
    aiAccuracy: 0,
    vehicleActive: 0,
    hardwareReady: 0,
    calibrationReady: 0,
    hash: "N/A",
    timestamp: new Date().toISOString(),
    status: status
});

// Broadcast helper
function broadcast(data) {
    const message = JSON.stringify(data);
    wss.clients.forEach((client) => {
        if (client.readyState === 1) { // 1 = OPEN
            client.send(message);
        }
    });
}

// Watchdog for hardware timeout
setInterval(() => {
    if (isHardwareConnected && (Date.now() - lastDataTime > TIMEOUT_MS)) {
        console.log("⏳ Hardware Timeout — Waiting for Device...");
        broadcast(getZeroState("Hardware Timeout — Waiting for Device"));
        isHardwareConnected = false;
    }
}, 1000);

/**
 * Auto-detect CP210x / Silicon Labs port and connect
 */
async function autoConnect() {
    if (port && port.isOpen) return;

    try {
        const ports = await SerialPort.list();
        // Silicon Labs CP210x typically has VID 10C4
        const target = ports.find(p =>
            p.vendorId?.toLowerCase() === '10c4' ||
            p.manufacturer?.includes('Silicon Labs') ||
            p.friendlyName?.includes('CP210x')
        );

        if (!target) {
            if (isHardwareConnected) {
                broadcast(getZeroState("Hardware Disconnected"));
                isHardwareConnected = false;
            }
            return;
        }

        console.log(`🔌 Connecting to ${target.path}...`);
        port = new SerialPort({
            path: target.path,
            baudRate: BAUD_RATE,
            autoOpen: false
        });

        parser = port.pipe(new ReadlineParser({ delimiter: '\r\n' }));

        port.open((err) => {
            if (err) {
                console.error('Error opening port: ', err.message);
                return;
            }
            console.log('✅ Hardware Connected');
            isHardwareConnected = true;
            lastDataTime = Date.now();
        });

        parser.on('data', (line) => {
            lastDataTime = Date.now();
            isHardwareConnected = true;
            processSerialLine(line);
        });

        port.on('close', () => {
            console.log('❌ Port closed');
            isHardwareConnected = false;
            broadcast(getZeroState("Hardware Disconnected"));
        });

        port.on('error', (err) => {
            console.error('Serial Error: ', err.message);
        });

    } catch (err) {
        console.error('AutoConnect Loop Error:', err.message);
    }
}

/**
 * Parse CSV format:
 * SOC,SOH,Voltage,Current,Power,Temp1,Temp2,Temp3,Temp4,Temp5,Temp6,Ambient,Risk,AIAccuracy,VehicleActive,HardwareReady,CalibrationReady,Hash
 */
function processSerialLine(line) {
    const parts = line.split(',').map(p => p.trim());

    // expecting 13 parts for 1-temp demo
    if (parts.length < 10) {
        console.log('⚠ Partial packet received:', line);
        return;
    }

    try {
        const data = {
            soc: parseFloat(parts[0]) || 0,
            soh: parseFloat(parts[1]) || 0,
            voltage: parseFloat(parts[2]) || 0,
            current: parseFloat(parts[3]) || 0,
            power: parseFloat(parts[4]) || 0,
            temps: [parseFloat(parts[5]) || 0],
            ambient: parseFloat(parts[6]) || 0,
            risk: parts[7] || "N/A",
            aiAccuracy: parseFloat(parts[8]) || 0,
            vehicleActive: parseInt(parts[9]) || 0,
            hardwareReady: parseInt(parts[10]) || 0,
            calibrationReady: parseInt(parts[11]) || 0,
            hash: parts[12] || "N/A",
            timestamp: new Date().toISOString(),
            status: "Hardware Connected"
        };

        // History Buffer (keeps smoothened/last 100 samples logic)
        historyBuffer.push(data);
        if (historyBuffer.length > 100) historyBuffer.shift();

        broadcast(data);
    } catch (e) {
        console.error('Parse Error:', e.message, 'Line:', line);
    }
}

// Start auto-connect loop
setInterval(autoConnect, SCAN_INTERVAL);
autoConnect();
