<script lang="ts">
  /** The mill's profile against the controller's own settings ($$, $I): only read, nothing written. */
  import { compareController, type ControllerRow } from '@swarf/cam';
  import { machine } from './machine.svelte.ts';
  import { store } from './store.svelte.ts';

  let { disabled = false }: { disabled?: boolean } = $props();
  let rows = $state<ControllerRow[] | null>(null);
  let readAt = $state('');
  let problem = $state('');
  let reading = $state(false);
  const off = $derived(rows?.filter((r) => r.status !== 'match').length ?? 0);

  async function compare(): Promise<void> {
    reading = true;
    problem = '';
    try {
      const r = await machine.readController();
      rows = compareController(store.job.machine, r);
      readAt = r.readAt ? new Date(r.readAt).toLocaleString() : '';
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    } finally {
      reading = false;
    }
  }
</script>

<div class="row">
  <button class="btn" onclick={compare} disabled={disabled || reading}>{reading ? 'Reading…' : 'Compare with controller'}</button>
</div>
<p class="muted small">Reads the controller's settings ($I, $${machine.ncsender ? ', as ncSender read them when it connected' : ''}) and sets them beside Machine settings. Nothing is written to either.</p>
{#if problem}<p class="diag error">{problem}</p>{/if}
{#if rows}
  <p class="muted small">{off ? `${off} of ${rows.length} differ or are missing.` : 'All match.'}{readAt ? ` Read by ncSender ${readAt}.` : ''}</p>
  <table>
    <thead><tr><th>Setting</th><th>Profile</th><th>Controller</th><th></th></tr></thead>
    <tbody>
      {#each rows as r (r.setting)}
        <tr class={r.status === 'match' ? '' : r.severity}>
          <td><code>{r.setting}</code> {r.label}</td><td>{r.profile}</td><td>{r.controller || '—'}</td>
          <td>{r.status === 'match' ? '✓' : r.note}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}

<style>
  .row { display: flex; gap: 6px; margin: 10px 0; }
  .muted { color: var(--ink-3); }
  .small { font-size: 12px; }
  .diag.error { margin: 6px 0; padding: 6px 9px; border-radius: 6px; font-size: 12.5px; background: var(--err-soft); color: var(--err); }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 2px 6px; border-bottom: 1px solid var(--line); vertical-align: top; }
  td:nth-child(2), td:nth-child(3) { font-variant-numeric: tabular-nums; white-space: nowrap; }
  code { font-family: var(--mono); }
  .error { background: var(--err-soft); color: var(--err); }
  .warning { background: var(--warn-soft); color: var(--warn); }
</style>
