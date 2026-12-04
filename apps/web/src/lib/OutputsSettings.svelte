<script lang="ts">
  /** Machine settings → Outputs: which output switches each function on this machine (docs/design/output-mapping.md). Every write is parsed as the machine. */
  import { Machine } from '@swarf/cam';
  import { addFunction, editController, editFunction, outputChoices, outputKey, outputRows, outputsSummary, removeFunction } from './form.ts';
  import { store } from './store.svelte.ts';

  const m = $derived(store.job.machine);
  const summary = $derived(outputsSummary(m));
  let error = $state('');
  let newName = $state('');

  function put(r: ReturnType<typeof Machine.safeParse>): boolean {
    if (!r.success) {
      error = r.error.issues.map((i) => `${i.path.join(' ')}: ${i.message}`).join('; ');
      return false;
    }
    error = '';
    store.set({ ...store.job, machine: r.data });
    return true;
  }
  const val = (e: Event) => (e.currentTarget as HTMLInputElement).value;
  const number = (s: string) => (s.trim() === '' ? undefined : Number(s.replace(',', '.')));
  function add(): void {
    if (newName.trim() && put(addFunction(m, newName))) newName = '';
  }
</script>

<details class="outputs">
  <summary>Outputs <span class="sum">({summary.text}){#if summary.warning}<span class="warn" title={summary.warning}>&nbsp;⚠ {summary.warning}</span>{/if}</span></summary>
  <p class="muted">What this machine switches, and on which output. Tools and operations name the functions; only this table says which M-code or aux output that is.</p>
  <div class="rows">
    <span class="head">Function</span><span class="head">Output</span><span class="head">Wait, s</span><span></span>
    {#each outputRows(m) as f (f.id)}
      <input type="text" aria-label="{f.id} name" value={f.name} maxlength="40" onchange={(e) => put(editFunction(m, f.id, { name: val(e) }))} />
      <select aria-label="{f.name} output" value={outputKey(f.output)} onchange={(e) => put(editFunction(m, f.id, { output: (e.currentTarget as HTMLSelectElement).value }))}>
        {#each outputChoices(m, f.output) as o (o.key)}<option value={o.key}>{o.label}</option>{/each}
      </select>
      <input type="text" inputmode="decimal" aria-label="{f.name} wait" value={f.wait} onchange={(e) => put(editFunction(m, f.id, { wait: number(val(e)) ?? 0 }))} />
      {#if removeFunction(m, f.id) !== m}
        <button class="ib" aria-label="Remove {f.name}" title="Remove" onclick={() => store.set({ ...store.job, machine: removeFunction(m, f.id) })}>×</button>
      {:else}<span></span>{/if}
    {/each}
  </div>
  <div class="row">
    <input type="text" aria-label="New function name" placeholder="Through-spindle coolant" maxlength="40" bind:value={newName} onkeydown={(e) => e.key === 'Enter' && add()} />
    <button class="btn" disabled={!newName.trim()} onclick={add}>+ function</button>
  </div>
  <h4>The controller</h4>
  <label class="f">M7 available <input type="checkbox" checked={m.controller.m7} onchange={(e) => put(editController(m, { m7: (e.currentTarget as HTMLInputElement).checked }))} /></label>
  <label class="f">Aux outputs <input type="text" inputmode="numeric" placeholder="unknown" value={m.controller.auxOutputs ?? ''} onchange={(e) => put(editController(m, { auxOutputs: number(val(e)) }))} /></label>
  <label class="f">Unwired function used
    <select value={m.controller.unmapped} onchange={(e) => put(editController(m, { unmapped: (e.currentTarget as HTMLSelectElement).value as 'warning' | 'error' }))}>
      <option value="warning">warn</option><option value="error">block</option>
    </select>
  </label>
  {#if error}<p class="err">{error}</p>{/if}
</details>

<style>
  .outputs { margin-top: 12px; }
  summary { cursor: pointer; color: var(--ink-2); font-weight: 600; padding: 4px 0; }
  .sum { font-weight: 400; color: var(--ink-3); }
  .warn { color: var(--warn); }
  .muted { color: var(--ink-3); font-size: 12px; margin: 4px 0 8px; }
  .rows { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) 52px 22px; gap: 4px 6px; align-items: center; }
  .head { font-size: 11.5px; color: var(--ink-3); }
  input[type='text'], select { border: 1px solid var(--line-2); border-radius: 6px; padding: 4px 7px; background: var(--panel); min-width: 0; }
  .ib { border: 0; background: none; color: var(--ink-3); font-size: 18px; padding: 0 4px; }
  .ib:hover { color: var(--err); }
  .row { display: flex; gap: 6px; margin: 8px 0; }
  .row input { flex: 1; }
  h4 { margin: 10px 0 6px; font-size: 12.5px; color: var(--ink-2); }
  .f { display: grid; grid-template-columns: 1fr 120px; gap: 10px; align-items: center; margin: 4px 0; color: var(--ink-2); }
  .f input[type='checkbox'] { justify-self: end; }
  .err { color: var(--err); font-size: 12px; margin: 4px 0; }
</style>
