// Optional asynchronous GPU timer. Never waits for the GPU or calls gl.finish().
export class GpuTimer {
  constructor(gl, enabled = false) {
    this.gl = gl;
    this.ext = enabled ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
    this.supported = !!this.ext;
    this.pending = []; this.active = null; this.lastMs = null;
  }
  begin() {
    this.lastMs = null;
    if (!this.supported || this.gl.isContextLost()) return;
    const gl = this.gl, ext = this.ext;
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { this.dispose(); return; }
    while (this.pending.length && gl.getQueryParameter(this.pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.pending.shift(), ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
      gl.deleteQuery(q);
      if (Number.isFinite(ns) && ns >= 0) this.lastMs = ns / 1e6;
    }
    if (this.active || this.pending.length >= 4) return;
    const q = gl.createQuery();
    if (q) { gl.beginQuery(ext.TIME_ELAPSED_EXT, q); this.active = q; }
  }
  end() {
    if (!this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.active); this.active = null;
  }
  dispose() {
    if (this.active) { this.gl.endQuery(this.ext.TIME_ELAPSED_EXT); this.gl.deleteQuery(this.active); }
    for (const q of this.pending) this.gl.deleteQuery(q);
    this.pending = []; this.active = null; this.lastMs = null;
  }
}
