<script lang="ts">
  /** The mill's profile against the controller's own settings ($$, $I); ticked rows can be taken into the profile, never written to the controller. */
  import { adoptController, compareController, type ControllerRow } from '@swarf/cam';
  import type { ControllerReadout } from '@swarf/grbl';
  import { machine } from './machine.svelte.ts';
  import { store } from './store.svelte.ts';

  let { disabled = false }: { disabled?: boolean } = $props();
  let readout = $state<ControllerReadout | null>(null);
  const rows = $derived<ControllerRow[] | null>(readout ? compareController(store.job.machine, readout) : null);
  let ticked = $state<string[]>([]);
  let readAt = $state('');
  let problem = $state('');
  let adoptNote = $state('');
  let reading = $state(false);
  const off = $derived(rows?.filter((r) => r.status !== 'match').length ?? 0);
  /** A row gets a tick box when adopting it alone would change the profile. */
  const adoptable = (setting: string) => {
    const a = readout && adoptController(store.job.machine, readout, [setting]);
    return !!a && (!a.ok || a.changes.length > 0);
  };

  async function compare(): Promise<void> {
    reading = true;
    problem = '';
    adoptNote = '';
    ticked = [];
    try {
      readout = await machine.readController();
      readAt = readout.readAt ? new Date(readout.readAt).toLocaleString() : '';
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    } finally {
      reading = false;
    }
  }

  function adopt(): void {
    if (!readout) return;
    const a = adoptController(store.job.machine, readout, ticked);
    if (!a.ok) {
      adoptNote = `Nothing adopted: ${a.reason}.`;
      return;
    }
    if (!a.changes.length) {
      adoptNote = 'Nothing to change.';
      return;
    }
    const list = a.changes.map((c) => `${c.setting} ${c.label}: ${c.from} → ${c.to}`).join('\n');
    if (!confirm(`Change the machine profile (not the controller):\n\n${list}`)) return;
    store.set({ ...store.job, machine: a.machine });
    adoptNote = `Adopted: ${a.changes.map((c) => `${c.label} ${c.from} → ${c.to}`).join('; ')}.`;
    ticked = [];
  }
</script>

<div class="row">
  <button class="btn" onclick={compare} disabled={disabled || reading}>{reading ? 'Reading…' : 'Compare with controller'}</button>
</div>
<p class="muted small">Reads the controller's settings ($I, $${machine.ncsender ? ', as ncSender read them when it connected' : ''}) and sets them beside Machine settings. Ticked rows can be adopted into the machine profile after you confirm; nothing is written to the controller.</p>
{#if problem}<p class="diag error">{problem}</p>{/if}
{#if rows}
  <p class="muted small">{off ? `${off} of ${rows.length} differ or are missing.` : 'All match.'}{readAt ? ` Read by ncSender ${readAt}.` : ''}</p>
  <table>
    <thead><tr><th>Adopt</th><th>Setting</th><th>Profile</th><th>Controller</th><th></th></tr></thead>
    <tbody>
      {#each rows as r (r.setting)}
        <tr class={r.status === 'match' ? '' : r.severity}>
          <td>{#if r.status === 'differs' && adoptable(r.setting)}<input type="checkbox" aria-label="Adopt {r.setting}" value={r.setting} bind:group={ticked} />{/if}</td>
          <td><code>{r.setting}</code> {r.label}</td><td>{r.profile}</td><td>{r.controller || '—'}</td>
          <td>{r.status === 'match' ? '✓' : r.note}</td>
        </tr>
      {/each}
    </tbody>
  </table>
  <div class="row"><button class="btn" onclick={adopt} disabled={!ticked.length}>Adopt selected</button></div>
  <p class="muted small">Into the profile, never less safe: max feed, max rpm and the envelope only go down, min rpm only up; the rapid rate and acceleration are the slowest axis ticked.</p>
{/if}
{#if adoptNote}<p class="small" role="status">{adoptNote}</p>{/if}

<style>
  .row { display: flex; gap: 6px; margin: 10px 0; }
  .muted { color: var(--ink-3); }
  .small { font-size: 12px; }
  .diag.error { margin: 6px 0; padding: 6px 9px; border-radius: 6px; font-size: 12.5px; background: var(--err-soft); color: var(--err); }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 2px 6px; border-bottom: 1px solid var(--line); vertical-align: top; }
  td:nth-child(3), td:nth-child(4) { font-variant-numeric: tabular-nums; white-space: nowrap; }
  code { font-family: var(--mono); }
  .error { background: var(--err-soft); color: var(--err); }
  .warning { background: var(--warn-soft); color: var(--warn); }
</style>
