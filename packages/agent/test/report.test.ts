/** report_problem: the assistant notes a problem for the user; it never changes the job. */
import { describe, expect, it, vi } from 'vitest';
import { EXAMPLES, type Job } from '@swarf/cam';
import { CAM_TOOLS, ProblemReport, runCamTool, runTabTool, chatTools, mcpTools, type JobPort } from '../src/index.ts';

const FULL = { kind: 'confusing', title: 'CHUCK message unclear', tried: 'update_operation op2 zEnd -40', happened: 'CHUCK error but the cut ends 5 mm from the jaws', helped: 'say how far the jaws are' };
const MINIMAL = { kind: 'idea', title: 'Knurling', happened: 'No knurling operation' };

function port(report?: JobPort['report']): JobPort & { set: ReturnType<typeof vi.fn> } {
  const job: Job = EXAMPLES.lathe();
  const before = JSON.stringify(job);
  const p = { get: () => job, set: vi.fn(), ...(report ? { report } : {}), before };
  return p;
}

describe('report_problem', () => {
  it('is offered to the in-app agent and to coding agents', () => {
    expect(CAM_TOOLS.at(-1)!.name).toBe('report_problem');
    expect(mcpTools().some((t) => t.name === 'report_problem')).toBe(true);
    expect(chatTools().some((t) => t.name === 'report_problem')).toBe(true);
  });

  it('takes a full or a minimal report and refuses anything else', () => {
    expect(ProblemReport.safeParse(FULL).success).toBe(true);
    expect(ProblemReport.safeParse(MINIMAL).success).toBe(true);
    expect(ProblemReport.safeParse({ ...MINIMAL, kind: 'rant' }).success).toBe(false);
    const { title: _t, ...noTitle } = MINIMAL;
    const { happened: _h, ...noHappened } = MINIMAL;
    expect(ProblemReport.safeParse(noTitle).success).toBe(false);
    expect(ProblemReport.safeParse(noHappened).success).toBe(false);
    expect(ProblemReport.safeParse({ ...MINIMAL, title: 'x'.repeat(121) }).success).toBe(false);
    for (const k of ['tried', 'happened', 'helped']) expect(ProblemReport.safeParse({ ...MINIMAL, [k]: 'x'.repeat(1001) }).success).toBe(false);
  });

  for (const [how, run] of [['runCamTool', runCamTool], ['runTabTool', runTabTool]] as const) {
    it(`${how}: hands the report to the port and leaves the job alone`, () => {
      const report = vi.fn().mockReturnValueOnce('noted').mockReturnValueOnce('duplicate');
      const p = port(report);
      const out = run(p, 'report_problem', FULL)!;
      expect(out.isError).toBe(false);
      expect(out.content).toMatch(/Noted for the user under Assistant feedback\. Carry on with the job\./);
      expect(report).toHaveBeenCalledWith(FULL);
      expect(run(p, 'report_problem', FULL)!.content).toMatch(/already noted/i);
      expect(p.set).not.toHaveBeenCalled();
      expect(JSON.stringify(p.get())).toBe((p as unknown as { before: string }).before);
    });

    it(`${how}: refuses bad input and stores nothing`, () => {
      const report = vi.fn();
      const p = port(report);
      const out = run(p, 'report_problem', { ...MINIMAL, kind: 'rant' })!;
      expect(out.isError).toBe(true);
      expect(out.content).toMatch(/^Invalid input: /);
      expect(report).not.toHaveBeenCalled();
      expect(p.set).not.toHaveBeenCalled();
    });

    it(`${how}: says reporting is not available where the port cannot take it`, () => {
      const p = port();
      const out = run(p, 'report_problem', MINIMAL)!;
      expect(out.isError).toBe(true);
      expect(out.content).toMatch(/not available/);
      expect(p.set).not.toHaveBeenCalled();
    });
  }
});
