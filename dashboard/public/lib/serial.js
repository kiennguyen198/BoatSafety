export class SerialInput {
  constructor(onLine, onStatus, onError) { this.onLine = onLine; this.onStatus = onStatus; this.onError = onError; this.connected = false; }
  static supported() { return 'serial' in navigator; }
  async connect(baudRate = 115200) {
    if (!SerialInput.supported()) throw new Error('Trình duyệt này chưa hỗ trợ USB Serial. Hãy mở bằng Chrome hoặc Edge.');
    if (this.port) return;
    this.port = await navigator.serial.requestPort();
    try {
      await this.port.open({ baudRate });
      this.connected = true; this.closing = false; this.onStatus(true);
      this.readTask = this.readLoop();
    } catch (error) { this.port = null; throw error; }
  }
  async readLoop() {
    const decoder = new TextDecoder('utf-8'); let buffer = ''; let dropping = false;
    try {
      this.reader = this.port.readable.getReader();
      while (!this.closing) {
        const { value, done } = await this.reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let pos;
        while ((pos = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, pos).trim(); buffer = buffer.slice(pos + 1);
          if (dropping) { dropping = false; continue; }
          if (line) this.onLine(line);
        }
        if (buffer.length > 16384) { buffer = ''; dropping = true; this.onError('Một dòng dữ liệu vượt quá 16 KB.'); }
      }
    } catch (error) { if (!this.closing) this.onError(`USB: ${error.message}`); }
    finally {
      this.reader?.releaseLock(); this.reader = null;
      try { await this.port?.close(); } catch {}
      this.port = null; this.connected = false; this.onStatus(false);
    }
  }
  async disconnect() { this.closing = true; try { await this.reader?.cancel(); } catch {} await this.readTask; }
}
