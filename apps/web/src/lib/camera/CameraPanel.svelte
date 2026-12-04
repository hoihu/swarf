<script lang="ts">
  import { onMount } from 'svelte';
  import { BOARD, TABLE_MARKER, TOOL_MARKER, boardImage, markerImage } from './cv.ts';
  import { camera, SIM_SOURCE } from './camera.svelte.ts';
  import { laserScan } from './laserscan.svelte.ts';
  import { machine } from '../machine.svelte.ts';
  import { store } from '../store.svelte.ts';
  import { tooling } from '../tooling.svelte.ts';
  import { simWorld } from '../simworld.ts';

  const lathe = $derived(store.job.machine.kind === 'lathe');
  const lens = $derived(camera.calib.lens);
  const pose = $derived(camera.calib.pose?.kind === store.job.machine.kind ? camera.calib.pose : undefined);
  let method = $state<'machine' | 'marker'>('machine');
  let span = $state({ x: 40, y: 25, z: 30 });
  /** Where the table marker goes to start with: the middle of the block, as big as fits on it with its white border (in 5 mm steps). */
  const markerStart = () => {
    const s = store.job.stock;
    if (s.kind !== 'block') return { x: 20, y: 20, size: 40 };
    const fits = Math.floor((Math.min(s.x, s.y) * 0.8 * 6) / 8 / 5) * 5;
    return { x: Math.round(s.x / 2), y: Math.round(s.y / 2), size: Math.max(10, Math.min(40, fits)) };
  };
  let markerAt = $state(markerStart());
  /** The fields were typed in: they no longer follow the stock. */
  let markerTyped = false;
  $effect(() => {
    void store.job.stock;
    if (!markerTyped) markerAt = markerStart();
  });
  // the simulated camera: the table marker lies on the stock where the fields say, while that way is chosen
  $effect(() => {
    const on = camera.source === SIM_SOURCE && method === 'marker' && !lathe && Number.isFinite(markerAt.x) && Number.isFinite(markerAt.y) && markerAt.size >= 10;
    simWorld.tableMarker = on ? { x: markerAt.x, y: markerAt.y, size: markerAt.size } : null;
  });
  let problem = $state('');
  const stockNow = $derived(store.job.stock);
  /** How far off the measured block is, and whether it matters (camera precision is a few tenths). */
  const blockDiff = $derived.by(() => {
    const f = camera.block;
    const s = stockNow;
    if (!f || s.kind !== 'block') return null;
    return { dx: f.corner[0], dy: f.corner[1], sx: f.x - s.x, sy: f.y - s.y, angle: f.angle };
  });
  const off = (v: number, tol = 0.3) => Math.abs(v) > tol;
  const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`;

  function useSize(): void {
    const f = camera.block;
    const s = store.job.stock;
    if (!f || s.kind !== 'block') return;
    store.set({ ...store.job, stock: { ...s, x: Math.round(f.x * 10) / 10, y: Math.round(f.y * 10) / 10 } });
  }
  // ---- the cutter in the spindle, the bar in the chuck
  const cutters = $derived(store.job.tools.filter((t) => t.diameter && (t.type === 'endmill' || t.type === 'drill' || t.type === 'chamfer' || t.type === 'threadmill')));
  let toolId = $state<number | null>(null);
  const wanted = $derived(cutters.find((t) => t.id === (toolId ?? tooling.pending ?? tooling.active)) ?? cutters[0]);
  /** What the camera's cutter says about the tool that should be in. */
  const toolVerdict = $derived.by(() => {
    const s = camera.tool;
    if (!s) return null;
    const tol = Math.max(0.5, s.expected * 0.1);
    const fits = Math.abs(s.diameter - s.expected) <= tol;
    // which of the job's cutters it looks like instead
    const like = fits ? null : cutters.filter((t) => Math.abs(t.diameter! - s.diameter) <= Math.max(0.5, t.diameter! * 0.1)).sort((a, b) => Math.abs(a.diameter! - s.diameter) - Math.abs(b.diameter! - s.diameter))[0];
    return { fits, like, long: Math.abs(s.tip) > 1 };
  });
  const barDiff = $derived.by(() => {
    const b = camera.bar;
    const s = stockNow;
    if (!b || s.kind !== 'bar') return null;
    return { d: b.diameter - s.diameter, out: b.stickout === null ? null : b.stickout - s.stickout, front: b.front === null ? null : b.front - s.front };
  });
  function useBar(): void {
    const b = camera.bar;
    const s = store.job.stock;
    if (!b || s.kind !== 'bar') return;
    const r = (v: number, step: number) => Math.round(v / step) * step;
    store.set({ ...store.job, stock: { ...s, diameter: +r(b.diameter, 0.1).toFixed(1), ...(b.stickout !== null ? { stickout: +r(b.stickout, 0.5).toFixed(1) } : {}), ...(b.front !== null ? { front: +r(b.front, 0.1).toFixed(1) } : {}) } });
  }
  const ENOUGH = 15;

  onMount(() => void camera.listSources());

  async function run(f: () => Promise<void>): Promise<void> {
    problem = '';
    try {
      await f();
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
  }

  /** The board and the markers at true size, for printing (A4 landscape, 100 %). */
  async function print(): Promise<void> {
    const cv = await camera.cv();
    const url = (img: ImageData) => {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d')!.putImageData(img, 0, 0);
      return c.toDataURL('image/png');
    };
    const bw = BOARD.nx * BOARD.square;
    const board = url(boardImage(cv, 12));
    const tool = url(markerImage(cv, TOOL_MARKER, 400));
    const table = url(markerImage(cv, TABLE_MARKER, 600));
    const w = window.open('', '_blank');
    if (!w) {
      problem = 'The browser blocked the print window: allow pop-ups for this page.';
      return;
    }
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>swarf camera calibration</title><style>
      @page { size: A4 landscape; margin: 12mm; }
      body { font: 11pt system-ui, sans-serif; margin: 0; color: #222; }
      .page { page-break-after: always; display: flex; flex-direction: column; align-items: center; gap: 4mm; }
      img { image-rendering: pixelated; display: block; }
      .row { display: flex; gap: 20mm; align-items: flex-end; }
      p { margin: 0; max-width: 250mm; }
    </style></head><body>
      <div class="page">
        <img src="${board}" style="width:${bw}mm">
        <p>Lens calibration board, ${BOARD.nx} × ${BOARD.ny} squares of ${BOARD.square} mm. Print at 100 % (no "fit to page"); glue it flat onto card or a board. Its exact size does not matter for the lens.</p>
      </div>
      <div class="page">
        <div class="row">
          <div><img src="${tool}" style="width:32mm"><p>Tool marker (${TOOL_MARKER})</p></div>
          <div><img src="${table}" style="width:${(markerAt.size * 8) / 6}mm"><p>Table marker (${TABLE_MARKER}), black square ${markerAt.size} mm<br>Top edge = this side up = +Y</p></div>
        </div>
        <p>Tool marker: stick it to the tool holder or spindle, facing the camera; it must not move against the tool while calibrating. Table marker (quick method, mill): measure its black square after printing.</p>
      </div>
      <script>window.onload = () => setTimeout(() => window.print(), 300);<\/script>
    </body></html>`);
    w.document.close();
  }
</script>

<section class="camera">
  <details class="how"><summary>How this works</summary><p class="muted small">A camera looking at the work area shows the toolpath drawn over the real picture: wrong work zero, clamps in the way or too little stock are seen before cutting.</p></details>

  <div class="row">
    <select value={camera.source} onchange={(e) => (camera.source = (e.currentTarget as HTMLSelectElement).value)} disabled={camera.running} aria-label="Camera">
      {#each camera.sources as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
    </select>
    {#if camera.running}
      <button class="btn" onclick={() => camera.stop()}>Stop</button>
    {:else}
      <button class="btn pri" onclick={() => run(() => camera.start())}>Start</button>
    {/if}
  </div>
  {#if camera.source === SIM_SOURCE}<p class="muted small">The simulated camera watches the simulated machine: connect it above to try the whole calibration without hardware.</p>{/if}
  {#if camera.status}<p class="muted small">{camera.status}</p>{/if}
  {#if camera.error}<p class="diag error">{camera.error}</p>{/if}

  {#if camera.running}
    <div class="views" role="group" aria-label="Show">
      <button class:on={camera.view === 'scene'} onclick={() => (camera.view = 'scene')}>3D</button>
      <button class:on={camera.view === 'camera'} onclick={() => (camera.view = 'camera')}>Camera</button>
      <button class:on={camera.view === 'overlay'} disabled={!camera.ready} onclick={() => (camera.view = 'overlay')}>Toolpath on camera</button>
    </div>

    <h4>1 · Lens <span class="muted small">{camera.width} × {camera.height}</span></h4>
    {#if lens && !camera.capturing}
      <p class="small">Calibrated from {lens.views} views: focal length {lens.fx.toFixed(0)} px, error {lens.rms.toFixed(2)} px{lens.rms > 1 ? ' (high: try again with the board flat and sharp)' : ''}.</p>
      <div class="row"><button class="btn" onclick={() => run(() => camera.startLens())}>Calibrate again</button><button class="link" onclick={() => camera.forget('lens')}>Forget</button></div>
    {:else if camera.capturing}
      <p class="small">Hold the board in front of the camera and move it: near and far, in every corner of the picture, tilted different ways. Views are kept as they come: <b>{camera.views.length}</b> of {ENOUGH}.</p>
      <div class="row">
        <button class="btn pri" disabled={camera.views.length < 8} onclick={() => run(() => camera.computeLens())}>Calibrate{camera.views.length < ENOUGH ? ` (${camera.views.length})` : ''}</button>
        <button class="btn" onclick={() => camera.stopLens()}>Cancel</button>
      </div>
    {:else}
      <p class="small">Print the board, then show it to the camera from many angles. Mount the camera firmly and lock its focus and zoom if it can: autofocus changes the lens, and the calibration with it.</p>
      <div class="row"><button class="btn" onclick={print}>Print board and markers</button><button class="btn pri" onclick={() => run(() => camera.startLens())}>Start</button></div>
    {/if}

    {#if lens}
      <h4>2 · Where the camera is</h4>
      {#if pose}
        <p class="small">
          {pose.method === 'machine' ? `Measured at ${pose.points} positions (marker error ${pose.rms.toFixed(2)} px, tool tip clicks ${pose.tipPx !== undefined ? pose.tipPx.toFixed(1) : '–'} px).` : `From the table marker (error ${pose.rms.toFixed(2)} px).`}
          {pose.frame === 'work' ? 'Relative to work zero: re-run it if you set a new work zero.' : 'In machine coordinates: it follows your work zero.'}
        </p>
        <div class="row"><button class="btn" onclick={() => camera.forget('pose')}>Measure again</button></div>

        {#if lathe}
          <h4>3 · Check the bar</h4>
          <p class="small">Measures the bar's outline in the picture: its diameter, how far it stands out of the chuck, and where its raw face is (that one needs Z zero set). The camera reads to a few tenths of a millimetre; it takes the spindle axis where the controller has X0.</p>
          <div class="row"><button class="btn pri" onclick={() => run(async () => void (await camera.checkBar()))}>Check the bar</button></div>
          {#if camera.bar && barDiff && stockNow.kind === 'bar'}
            <ul class="result">
              <li class:warn={off(barDiff.d, 0.4)}>Ø{camera.bar.diameter.toFixed(1)}{off(barDiff.d, 0.4) ? ` (the job says Ø${stockNow.diameter})` : ', as in the job.'}</li>
              <li class:warn={barDiff.out === null || off(barDiff.out, 1)}>
                {#if camera.bar.stickout === null}The chuck's face or the bar's end could not be made out.
                {:else}{camera.bar.stickout.toFixed(1)} mm out of the chuck{off(barDiff.out ?? 0, 1) ? ` (the job says ${stockNow.stickout}): ${(barDiff.out ?? 0) < 0 ? 'less than the job counts on. Operations near the chuck would run into the jaws.' : 'more than the job says: more overhang, and the checks place the jaws further forward than they are.'}` : ', as in the job.'}{/if}
              </li>
              {#if camera.bar.front !== null && barDiff.front !== null}
                <li class:warn={off(barDiff.front, 0.5)}>Raw face at Z{signed(camera.bar.front)}{off(barDiff.front, 0.5) ? ` (the job says Z${signed(stockNow.front)}): ${camera.bar.front < 0 ? 'behind Z0: there is nothing to face, the part comes out short. Set Z zero again.' : 'the facing cut is that much deeper or shallower than planned.'}` : ', as in the job.'}</li>
              {/if}
              {#if Math.abs(camera.bar.offset) > 1}<li class="warn">The outline sits {Math.abs(camera.bar.offset).toFixed(1)} mm off the spindle axis as the camera has it: X zero is not on the axis, or the camera has moved since it was calibrated.</li>{/if}
            </ul>
            {#if off(barDiff.d, 0.4) || off(barDiff.out ?? 0, 1) || off(barDiff.front ?? 0, 0.5)}<div class="row"><button class="btn" onclick={useBar}>Use what the camera sees as the stock</button></div>{/if}
          {/if}
        {/if}
        {#if !lathe}
          <h4>3 · Check the setup</h4>
          <p class="small">Compares the block in the picture with the job: where its front-left corner is (the job's X0 Y0), its length and width, and whether it sits square. Needs Z zero on the block's top; the camera reads to a few tenths of a millimetre.</p>
          <div class="row"><button class="btn pri" onclick={() => run(async () => void (await camera.checkBlock()))}>Check the block</button></div>
          {#if blockDiff && camera.block}
            <ul class="result">
              <li class:warn={off(blockDiff.dx) || off(blockDiff.dy)}>
                Front-left corner at X{signed(blockDiff.dx)} Y{signed(blockDiff.dy)}{off(blockDiff.dx) || off(blockDiff.dy) ? ': the work zero is not on the corner. Touch off again (or move the job), the cuts would land that far off.' : ': on the work zero.'}
              </li>
              <li class:warn={off(blockDiff.sx) || off(blockDiff.sy)}>
                {camera.block.x.toFixed(1)} × {camera.block.y.toFixed(1)} mm{off(blockDiff.sx) || off(blockDiff.sy) ? ` (the job says ${stockNow.kind === 'block' ? `${stockNow.x} × ${stockNow.y}` : ''})` : ', as in the job.'}
                {#if off(blockDiff.sx) || off(blockDiff.sy)}<button class="link" onclick={useSize}>Use this size</button>{/if}
              </li>
              <li class:warn={off(blockDiff.angle, 0.2)}>
                {off(blockDiff.angle, 0.2) ? `Turned ${blockDiff.angle.toFixed(1)}° against X: square the block (or the vise) to the table.` : 'Square to X.'}
              </li>
            </ul>
          {/if}

          <h4>The cutter in the spindle</h4>
          <p class="small">After a tool change: the camera measures the cutter's outline and tells whether it is the one the job wants, and whether its tip is where the zero assumes. Raise the cutter clear of the work, in front of something plain.</p>
          <div class="row">
            <label class="small">Should be
              <select value={wanted?.id} onchange={(e) => (toolId = Number((e.currentTarget as HTMLSelectElement).value))}>
                {#each cutters as t (t.id)}<option value={t.id}>T{t.id} Ø{t.diameter}</option>{/each}
              </select>
            </label>
            <button class="btn" disabled={!wanted} onclick={() => run(async () => void (await camera.checkTool(wanted!.diameter!)))}>Check the tool</button>
          </div>
          {#if camera.tool && toolVerdict}
            <ul class="result">
              <li class:warn={!toolVerdict.fits}>
                The camera sees a Ø{camera.tool.diameter.toFixed(1)} cutter{toolVerdict.fits ? `: fits Ø${camera.tool.expected}.` : `, not Ø${camera.tool.expected}${toolVerdict.like ? `: it looks like T${toolVerdict.like.id} (${toolVerdict.like.name})` : ''}. Do not start before this is cleared up.`}
              </li>
              <li class:warn={toolVerdict.long}>
                {toolVerdict.long ? `Its tip is ${Math.abs(camera.tool.tip).toFixed(1)} mm ${camera.tool.tip < 0 ? 'lower' : 'higher'} than the zero assumes: carry the zero over to this tool (Tool changes, above this) before cutting.` : 'Its tip is where the zero has it, within what the camera can tell (a few tenths: no substitute for touching off).'}
              </li>
              {#if Math.abs(camera.tool.offset) > 1}<li class="warn">The outline sits {Math.abs(camera.tool.offset).toFixed(1)} mm off the spindle axis as the camera has it: the camera has moved since it was calibrated, or something else is being measured.</li>{/if}
            </ul>
          {/if}

          <h4>4 · Line laser</h4>
          <p class="small">A line laser on the spindle head, switched by the output its function is wired to (Setup → Machine settings → Outputs), slanting down onto the work. The camera sees where its line falls; that gives heights (about 0.05–0.1 mm) and, swept across the work, a height map of the setup: how flat the top is, and the clamps beside the block with their height.</p>
          {#if camera.calib.laser}
            <p class="small">Laser calibrated from {camera.calib.laser.points} points (scatter {camera.calib.laser.rms.toFixed(3)} mm).</p>
          {/if}
          <div class="row">
            <button class="btn" disabled={laserScan.busy || !machine.connected} onclick={() => laserScan.calibrate()}>{camera.calib.laser ? 'Calibrate again' : 'Calibrate the laser'}</button>
            <button class="btn pri" disabled={laserScan.busy || !machine.connected || !camera.calib.laser} onclick={() => laserScan.scan()}>Scan the setup</button>
            {#if laserScan.busy}<button class="link" onclick={() => laserScan.cancel()}>Stop</button>{/if}
          </div>
          <p class="muted small">Calibrate once, after setting Z zero on the top with the touch plate: it goes over the middle of the block and up through four heights. Scan from a height that clears every clamp: the line sweeps the block and 35 mm around it.</p>
          {#if laserScan.busy}<p class="small"><b>{laserScan.step}…</b></p>{/if}
          {#if laserScan.result}
            {@const t = laserScan.result.top}
            <ul class="result">
              <li>Top from Z{t.lowest.toFixed(2)} to Z{t.highest.toFixed(2)}, {t.flatness.toFixed(2)} mm off flat; sloping {t.slopeX.toFixed(2)} mm per 100 mm in X, {t.slopeY.toFixed(2)} in Y.{#if t.covered} (About {t.covered} mm² of it left out: something lies on it.){/if}</li>
              {#if laserScan.result.obstacles.length}
                {@const obs = laserScan.result.obstacles}
                {@const over = obs.filter((o) => o.overTop)}
                <li class="warn">
                  {obs.length} box{obs.length > 1 ? 'es' : ''} around what holds the block (a thing with steps, like a strap with a nut and bolt, is a box per step):
                  {obs.map((o) => `X${o.x0.toFixed(0)}…${o.x1.toFixed(0)} Y${o.y0.toFixed(0)}…${o.y1.toFixed(0)} up to Z${o.top.toFixed(1)}`).join('; ')}.
                  <button class="link" onclick={() => laserScan.addObstacles()}>Add to the job</button>
                </li>
                {#if over.length}<li class="warn">{over.length === 1 ? 'One of them reaches' : `${over.length} of them reach`} over the top: in the way of facing it.</li>{/if}
              {:else}
                <li>Nothing standing beside the block.</li>
              {/if}
            </ul>
            <div class="row"><button class="link" onclick={() => laserScan.clear()}>Clear the scan</button></div>
          {/if}
          {#if laserScan.error}<p class="diag error">{laserScan.error}</p>{/if}
        {/if}
      {:else}
        {#if !lathe}
          <div class="views" role="group" aria-label="Method">
            <button class:on={method === 'machine'} onclick={() => (method = 'machine')}>Machine moves a marker</button>
            <button class:on={method === 'marker'} onclick={() => (method = 'marker')}>Marker on the stock</button>
          </div>
        {/if}
        {#if method === 'machine' || lathe}
          <p class="small">Stick the tool marker to the {lathe ? 'tool post' : 'spindle'} facing the camera. Jog the tool to the middle of the work area, clear of everything{lathe ? ' (the grid goes outwards in X and away from the chuck in Z)' : ' (the grid goes up from there)'}. The machine then moves through a grid and the camera finds the marker each time; at the end, click the tool tip at four points.</p>
          <div class="grid">
            {#if lathe}
              <label>X out <input type="number" bind:value={span.x} min="5" max="100" /> mm</label>
              <label>Z away <input type="number" bind:value={span.z} min="10" max="200" /> mm</label>
            {:else}
              <label>X ± <input type="number" bind:value={span.x} min="5" max="200" /> mm</label>
              <label>Y ± <input type="number" bind:value={span.y} min="5" max="200" /> mm</label>
              <label>Z up <input type="number" bind:value={span.z} min="5" max="100" /> mm</label>
            {/if}
          </div>
          {#if camera.busy}
            <p class="small"><b>{camera.progress}</b></p>
            <button class="btn" onclick={() => camera.cancel()}>Stop</button>
          {:else}
            <button class="btn pri" disabled={!machine.connected || machine.status?.state !== 'Idle'} onclick={() => run(() => camera.calibratePose(span))}>Measure</button>
            {#if !machine.connected}<p class="muted small">Connect the machine first.</p>{/if}
          {/if}
        {:else}
          <p class="small">Lay the table marker flat on the stock top, edges along X and Y, its top edge towards +Y. Where is its centre, and how big is its black square (measured)?</p>
          <div class="grid">
            <label>X <input type="number" bind:value={markerAt.x} oninput={() => (markerTyped = true)} /> mm</label>
            <label>Y <input type="number" bind:value={markerAt.y} oninput={() => (markerTyped = true)} /> mm</label>
            <label>Square <input type="number" bind:value={markerAt.size} oninput={() => (markerTyped = true)} min="10" /> mm</label>
          </div>
          <button class="btn pri" onclick={() => run(() => camera.calibratePoseFromMarker({ x: markerAt.x, y: markerAt.y }, markerAt.size))}>Measure</button>
          <p class="muted small">Quicker, less exact than letting the machine move a marker{machine.connected ? '' : '; without the machine connected it is tied to the current work zero'}.</p>
        {/if}
      {/if}
    {/if}
  {/if}
  {#if problem}<p class="diag error">{problem}</p>{/if}
</section>

<style>
  .how summary { cursor: pointer; color: var(--link); font-size: 12.5px; font-weight: 600; }
  .how p { margin-top: 6px; }
  .camera { display: flex; flex-direction: column; gap: 8px; }
  h4 { margin: 8px 0 0; font-size: 13px; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .row select { flex: 1; min-width: 0; border: 1px solid var(--line-2); border-radius: 6px; padding: 5px 8px; background: var(--panel); }
  .views { display: inline-flex; border: 1px solid var(--line-2); border-radius: 8px; overflow: hidden; align-self: flex-start; }
  .views button { border: 0; background: var(--panel); padding: 5px 10px; font-size: 12.5px; color: var(--ink-2); }
  .views button + button { border-left: 1px solid var(--line-2); }
  .views button.on { background: var(--ink); color: var(--panel); }
  .views button:disabled { opacity: 0.45; }
  .grid { display: flex; gap: 10px; flex-wrap: wrap; }
  .grid label { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; color: var(--ink-2); }
  .grid input { width: 64px; border: 1px solid var(--line-2); border-radius: 6px; padding: 4px 6px; background: var(--panel); text-align: right; }
  .small { font-size: 12.5px; margin: 0; }
  .muted { color: var(--ink-3); }
  .result { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; }
  .result li.warn { color: var(--warn, #b26b00); font-weight: 500; }
  .result .link { margin-left: 6px; }
  .link { border: 0; background: none; color: var(--accent-ink, #2a6fb0); text-decoration: underline; padding: 0; font-size: 12.5px; cursor: pointer; }
</style>
