'use client';
/**
 * VDP ▸ Changes lane (Daily Review phase 3): a calm tree. Companies are folded group headers with their counts
 * ("Acme · 5 to push · 1 needs you"), at most four open (needs-you first; a ?focus= node always opens); under each VDP
 * a People line (./VdpPeople.tsx) and one line per item: tick · title · one verb · ›. Eight lines, then "Show N more".
 * Everything else about an item (why, who applies it, its suggestion, what autopilot did) is in its side panel.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api, type ApiError } from '@/client/api';
import { toast } from '@/client/toast';
import { Button, cn } from '@/ui';
import { errorText } from '@/lib/error-text';
import type { VdpCoveragePayload } from '@/contract';
import { applyValues, needsInput, tickState, whyNot, type TreeRow } from './vdp-tree-derive';
import { companyCounts, showSectionLabel, visibleItems, type ChangeCompany, type ChangeItem, type ChangeVdp } from './vdp-lanes-derive';
import { whoLine } from './vdp-changes-derive';
import { peopleOfVdp } from './vdp-people';
import { VdpInputs, VdpStatusChip } from './VdpItem';
import { VdpPeople } from './VdpPeople';

type Values = Record<string, Record<string, string>>;

export interface LaneCtx {
  cov: VdpCoveragePayload;
  rows: TreeRow[];
  values: Values;
  ticked: ReadonlySet<string>;
  forms: ReadonlySet<string>;
  open: ReadonlySet<string>;
  more: ReadonlySet<string>;
  onToggleCompany: (id: string, open: boolean) => void;
  onMore: (vdpKey: string) => void;
  onToggle: (r: TreeRow) => void;
  onValue: (key: string, field: string, v: string) => void;
  onForm: (key: string) => void;
  onStage: (r: TreeRow) => void;
  onOpen: (r: TreeRow) => void;
  staging: boolean;
}

const SECTION_TITLE: Record<string, string> = { opportunities: 'Opportunities', people: 'People', use_cases: 'Use cases', assets: 'Assets', header: 'Header' };

export function ChangesTree({ groups, ctx }: { groups: ChangeCompany[]; ctx: LaneCtx }) {
  if (!groups.length) {
    return (
      <p className="px-3 py-4 text-body text-muted" data-testid="vdp-no-changes">
        Nothing to push: every open opportunity where your DC is 100% is on a VDP that has what the app checks.
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-col" data-testid="vdp-tree">
      {groups.map((g) => (
        <CompanyGroup key={g.id} g={g} ctx={ctx} />
      ))}
    </div>
  );
}

function CompanyGroup({ g, ctx }: { g: ChangeCompany; ctx: LaneCtx }) {
  const open = ctx.open.has(g.id);
  return (
    <section className="min-w-0 border-b border-line last:border-b-0" data-vdp-node={g.head.detailsKey} data-testid="vdp-company" data-open={open ? 'true' : 'false'}>
      <h3 className="m-0">
        <button type="button" aria-expanded={open} onClick={() => ctx.onToggleCompany(g.id, !open)} className="flex w-full min-w-0 items-center gap-2 px-3 py-2.5 text-left hover:bg-surface-sunken focus-visible:shadow-focus focus-visible:outline-none" data-testid="vdp-company-toggle">
          <span aria-hidden className="w-3 shrink-0 text-muted">
            {open ? '▾' : '▸'}
          </span>
          <span className="min-w-0 truncate text-body font-bold text-fg-heading">{g.name}</span>
          <span className="shrink-0 text-caption text-muted tabular-nums">
            {'· '}
            {g.toPush ? `${g.toPush} to push` : null}
            {g.toPush && g.needsYou ? ' · ' : null}
            {g.needsYou ? <span className="font-bold text-danger-700">{`${g.needsYou} ${g.needsYou === 1 ? 'needs' : 'need'} you`}</span> : null}
            {!g.toPush && !g.needsYou ? companyCounts(g) : null}
          </span>
        </button>
      </h3>
      {open ? (
        <div className="flex min-w-0 flex-col gap-3 pr-3 pb-3 pl-8">
          {g.vdps.map((v) => (
            <VdpBlock key={v.key} v={v} ctx={ctx} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function VdpBlock({ v, ctx }: { v: ChangeVdp; ctx: LaneCtx }) {
  const info = v.head.vdp;
  const people = info?.exists ? peopleOfVdp(ctx.cov, v.key) : null;
  const { shown, hidden } = visibleItems(v.items, ctx.more.has(v.key));
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-vdp-node={v.key} data-testid="vdp-node">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <button type="button" className="min-w-0 truncate text-left text-body font-bold text-fg-heading hover:underline" onClick={() => ctx.onOpen(v.head)} data-testid="vdp-group-open">
          {info?.label ?? v.head.title}
        </button>
        {info?.status ? <VdpStatusChip status={info.status} /> : null}
      </div>
      {people ? <VdpPeople vdpKey={v.key} aes={people.aes} /> : null}
      <ul className="flex min-w-0 flex-col" data-testid="vdp-change-rows">
        {shown.map((it, i) => (
          <ItemLine key={it.row.id} it={it} ctx={ctx} label={showSectionLabel(v, it.row.section, shown[i - 1]?.row.section) ? SECTION_TITLE[it.row.section!] : null} />
        ))}
      </ul>
      {hidden > 0 ? (
        <button type="button" className="self-start px-1 text-caption font-bold text-link hover:underline" onClick={() => ctx.onMore(v.key)} data-testid="vdp-show-more">
          {`Show ${hidden} more`}
        </button>
      ) : null}
    </div>
  );
}

/** The one verb of an item line: Stage (ready), Fill in / Fix (needs me), Find assets, Open. */
function verbOf(it: ChangeItem, inputs: boolean): { label: string; kind: 'stage' | 'form' | 'open' | 'find' } | null {
  const r = it.row;
  if (r.disabled) return null;
  if (r.step?.kind === 'find_assets') return { label: 'Find assets', kind: 'find' };
  if (it.ready) return { label: 'Stage', kind: 'stage' };
  if (inputs) return { label: 'Fill in', kind: 'form' };
  return { label: r.step?.kind === 'assets' ? 'Open' : 'Fix', kind: 'open' };
}

/** Who applies the item, as its hover text (the full story is in the side panel). */
function whoOf(r: TreeRow, autopilotOn: boolean): string {
  if (r.step) return whoLine({ ...r.step, disabled: null }, autopilotOn);
  return r.asset ? whoLine({ policy: r.asset.policy, state: r.asset.state, check: 'missing', disabled: null }, autopilotOn) : '';
}

function ItemLine({ it, ctx, label }: { it: ChangeItem; ctx: LaneCtx; label: string | null }) {
  const r = it.row;
  const apply = r.step?.apply ?? r.asset?.apply ?? null;
  const st = r.step?.state ?? r.asset?.state ?? 'todo';
  const suggestion = st === 'todo' ? (r.step?.suggestion ?? null) : null;
  const key = r.key;
  const typed = key ? (ctx.values[key] ?? {}) : {};
  const editable = !!apply && !r.disabled && st === 'todo' && apply.fields.some((f) => !f.fixed);
  const inputs = editable && needsInput(apply, suggestion);
  const formOpen = !!key && editable && (ctx.forms.has(key) || (inputs && Object.keys(typed).length > 0));
  const verb = verbOf(it, inputs);
  const failed = r.push && (r.push.state === 'failed' || r.push.state === 'skipped');
  return (
    <>
      {label ? (
        <li className="pt-2 pl-7 text-caption font-bold tracking-wide text-muted uppercase" data-section={r.section}>
          {label}
        </li>
      ) : null}
      <li className={cn('flex min-h-9 min-w-0 items-center gap-2 rounded-sm', r.level === 3 && 'pl-4', ctx.ticked.has(key ?? '') && 'bg-surface-sunken')} data-change={r.ref} data-state={st} data-disabled={r.disabled ? 'true' : undefined} data-needs={it.needs ? 'true' : undefined} data-kind={r.kind}>
        <Tick row={r} ctx={ctx} />
        <button type="button" className={cn('min-w-0 flex-1 truncate text-left hover:underline', r.disabled ? 'text-muted' : 'text-fg', it.needs && 'font-bold')} title={r.disabled ?? [r.title, whoOf(r, ctx.cov.autopilot.on)].filter(Boolean).join(' · ')} onClick={() => ctx.onOpen(r)} data-testid="vdp-item-open">
          {r.title}
        </button>
        {failed ? <span className="shrink-0 text-caption font-bold text-danger-700">Not pushed</span> : null}
        {verb?.kind === 'find' ? (
          <FindAssets detailsKey={r.detailsKey} />
        ) : verb ? (
          <Button
            size="sm"
            variant={it.needs ? 'secondary' : 'quiet'}
            disabled={verb.kind === 'stage' && ctx.staging}
            aria-expanded={verb.kind === 'form' ? formOpen : undefined}
            onClick={() => (verb.kind === 'stage' ? ctx.onStage(r) : verb.kind === 'form' && key ? ctx.onForm(key) : ctx.onOpen(r))}
            data-testid={verb.kind === 'stage' ? 'vdp-apply' : verb.kind === 'form' ? 'vdp-fill' : 'vdp-fix'}
          >
            {verb.kind === 'form' && formOpen ? 'Hide' : verb.label}
          </Button>
        ) : (
          <span className="shrink-0 text-caption text-muted" title={r.disabled ?? undefined}>
            Waiting on VDP
          </span>
        )}
        <button type="button" className="inline-flex size-8 shrink-0 items-center justify-center text-muted hover:text-fg focus-visible:shadow-focus focus-visible:outline-none" aria-label={`Details: ${r.title}`} onClick={() => ctx.onOpen(r)}>
          <span aria-hidden>›</span>
        </button>
      </li>
      {apply && key && formOpen ? (
        <li className="pb-2 pl-7">
          <VdpInputs apply={apply} values={applyValues(apply, typed, suggestion)} onChange={(f, v) => ctx.onValue(key, f, v)} footer={<span className="text-caption text-muted">Tick it once it is filled in; nothing reaches VDP before you push.</span>} />
        </li>
      ) : null}
    </>
  );
}

/** The checkbox of an item (mixed when only some of what is under it is ticked); none when nothing can go. */
function Tick({ row, ctx }: { row: TreeRow; ctx: LaneCtx }) {
  const ref = useRef<HTMLInputElement>(null);
  const st = tickState(row, ctx.ticked, ctx.rows, ctx.values);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = st === 'some';
  }, [st]);
  const why = row.key && st === 'off' ? whyNot(row, ctx.rows, ctx.values) : null;
  if (st === 'off' && !why) return <span className="h-8 w-5 shrink-0" aria-hidden />;
  return (
    <span className="flex h-8 w-5 shrink-0 items-center" title={why ?? undefined}>
      <input ref={ref} type="checkbox" aria-label={`Select: ${row.title}`} className="size-4 accent-current disabled:opacity-40" checked={st === 'all'} disabled={st === 'off'} onChange={() => ctx.onToggle(row)} data-testid="vdp-change-tick" data-tick={st} />
    </span>
  );
}

/** "Find assets" (D-63: in-app, never a handoff): a read-only research run whose finds become items here. */
function FindAssets({ detailsKey }: { detailsKey: string }) {
  const qc = useQueryClient();
  const go = useMutation({
    mutationFn: () => api('findVdpAssets', { body: { key: detailsKey } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['deals'] });
      const e = r.entity;
      toast(e.started ? { key: `vdp-find-${detailsKey}`, tone: 'success', title: 'Looking for assets', body: `Drive, Slack, Gmail and Calendar, up to $${e.estimateUsd.toFixed(2)}. The finds show here.` } : { key: `vdp-find-${detailsKey}`, tone: 'error', title: "Couldn't start Find assets", body: e.note ?? e.skipped[0]?.why ?? 'Nothing to run' });
    },
    onError: (e: ApiError) => toast({ key: `vdp-find-${detailsKey}`, tone: 'error', title: "Couldn't start Find assets", body: errorText(e, 200) }),
  });
  return (
    <Button size="sm" variant="quiet" icon="search" loading={go.isPending} onClick={() => go.mutate()} data-testid="vdp-find-assets">
      Find assets
    </Button>
  );
}
