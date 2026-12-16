'use client';
/**
 * VDP ▸ Sending lane (Daily Review phase 3), last on the page: one line per push run that is going or needs a fix
 * (● running, a red ▲ when something failed, the title, "done 23 of 31", the one next action or the failure's one fix),
 * the finished ones folded under "Finished this week: N pushes ▸". Below, in this order: the push runs in full
 * (./VdpPushRuns.tsx), "Not pushed", staged changes no row shows, and what autopilot applied (newest 5, Show all).
 * Past pushes are history here, never at the top of the page.
 */
import { useState } from 'react';
import type { VdpCoveragePayload } from '@/contract';
import { Pane, SectionHead } from '@/components/deals/context-frame';
import { StatusBadge } from '@/components/domain';
import { clock, dayLabel } from '@/components/domain/lib/time';
import { Button, cn } from '@/ui';
import { autopilotLabel, type PushFailure } from './vdp-changes-derive';
import { adminTitle } from './vdp-derive';
import { foldRecent, type PushLine, type SendingModel } from './vdp-lanes-derive';
import { OpenInVdp } from './VdpItem';
import { VdpPushRuns } from './VdpPushRuns';

export interface SendingProps {
  cov: VdpCoveragePayload;
  model: SendingModel;
  tz?: string;
  notPushed: PushFailure[];
  onDismissNotPushed: () => void;
  orphans: Array<{ draft: Parameters<typeof adminTitle>[0]; group?: string }>;
  stale: (draftId: string) => boolean;
  onDraft: (id: string) => void;
  onDiscard: (id: string) => void;
}

export function VdpSendingBody(p: SendingProps) {
  const { cov, model, tz } = p;
  return (
    <div className="flex min-w-0 flex-col gap-3 px-3 py-3" data-testid="vdp-sending">
      {model.lines.length ? (
        <ul className="flex min-w-0 flex-col" data-testid="vdp-push-lines">
          {model.lines.map((l) => (
            <PushLineRow key={l.id} l={l} tz={tz} />
          ))}
        </ul>
      ) : (
        <p className="text-caption text-muted">No push is running.</p>
      )}
      <Finished model={model} tz={tz} />
      <VdpPushRuns runs={cov.pushes} tz={tz} onDraft={p.onDraft} />
      {p.notPushed.length ? (
        <Pane
          aria-label="Not pushed"
          scroll={false}
          data-testid="vdp-not-pushed"
          head={
            <SectionHead
              title="Not pushed"
              count={p.notPushed.length}
              sub="the last push could not send these: fix what it says, then push again"
              action={
                <Button size="xs" variant="quiet" onClick={p.onDismissNotPushed}>
                  Dismiss
                </Button>
              }
            />
          }
        >
          <ul className="divide-y divide-line">
            {p.notPushed.map((f) => (
              <li key={f.itemKey} className="flex min-w-0 flex-col gap-0.5 px-5 py-2.5" data-item-key={f.itemKey}>
                <span className="min-w-0 font-bold break-words text-fg-heading">{f.label}</span>
                <span className="min-w-0 text-caption break-words text-danger-700">{f.why}</span>
              </li>
            ))}
          </ul>
        </Pane>
      ) : null}
      {p.orphans.length ? (
        <Pane aria-label="Staged, waiting for your Apply" scroll={false} head={<SectionHead title="Staged, waiting for your Apply" count={p.orphans.length} sub="nothing reaches VDP until you Apply each one" />}>
          <ul className="divide-y divide-line">
            {p.orphans.map((it) => (
              <li key={it.draft.id} className="flex min-w-0 flex-wrap items-center gap-3 px-5 py-2.5">
                <span className="min-w-0 flex-1 font-bold text-fg-heading">{adminTitle(it.draft)}</span>
                {p.stale(it.draft.id) ? (
                  <>
                    <StatusBadge tone="warning" icon="clock">
                      Stale: still want this?
                    </StatusBadge>
                    <Button size="sm" variant="quiet" onClick={() => p.onDiscard(it.draft.id)}>
                      Discard
                    </Button>
                  </>
                ) : null}
                {it.group === 'failed' ? (
                  <StatusBadge tone="danger" icon="error">
                    Failed
                  </StatusBadge>
                ) : null}
                <Button size="sm" variant="secondary" onClick={() => p.onDraft(it.draft.id)}>
                  Review & apply
                </Button>
              </li>
            ))}
          </ul>
        </Pane>
      ) : null}
      {cov.autopilot.on || cov.autopilot.recent.length ? <Recent entries={cov.autopilot.recent} tz={tz} onDraft={p.onDraft} /> : null}
    </div>
  );
}

/** One push: ● (running) or a red ▲ (needs a fix), its title, how far, and the one next action. */
function PushLineRow({ l, tz }: { l: PushLine; tz?: string }) {
  const bad = l.state === 'needs_fix';
  return (
    <li className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 py-1" data-push-line={l.id} data-state={l.state}>
      <span aria-hidden className={cn('w-4 shrink-0 text-center', bad ? 'text-danger-700' : 'text-accent')}>
        {bad ? '▲' : '●'}
      </span>
      <span className="min-w-0 flex-1 truncate text-body text-fg" title={`${l.title} · ${dayLabel(l.at, tz)} ${clock(l.at, tz)}`}>
        {l.title}
      </span>
      <span className="shrink-0 text-caption text-muted tabular-nums">{l.progress}</span>
      <span className={cn('min-w-0 basis-full pl-6 text-caption break-words', bad ? 'text-danger-700' : 'text-muted')}>{l.next}</span>
    </li>
  );
}

function Finished({ model, tz }: { model: SendingModel; tz?: string }) {
  const [open, setOpen] = useState(false);
  if (!model.finishedThisWeek && !model.finished.length) return null;
  const n = model.finishedThisWeek || model.finished.length;
  return (
    <div className="min-w-0" data-testid="vdp-finished">
      <button type="button" aria-expanded={open} onClick={() => setOpen((x) => !x)} className="text-caption font-bold text-link hover:underline focus-visible:shadow-focus focus-visible:outline-none">
        {`Finished this week: ${n} ${n === 1 ? 'push' : 'pushes'} ${open ? '▾' : '▸'}`}
      </button>
      {open ? (
        <ul className="mt-1 flex min-w-0 flex-col">
          {model.finished.map((l) => (
            <li key={l.id} className="flex min-w-0 items-center gap-2 py-1 text-caption text-muted" data-push-line={l.id} data-state="done">
              <span aria-hidden className="w-4 shrink-0 text-center">
                ●
              </span>
              <span className="min-w-0 flex-1 truncate">{`${l.title} · ${dayLabel(l.at, tz)}`}</span>
              <span className="shrink-0 tabular-nums">{l.progress}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Autopilot's recent applies and failures, newest first: five, then "Show all". */
function Recent({ entries, tz, onDraft }: { entries: VdpCoveragePayload['autopilot']['recent']; tz?: string; onDraft: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const { shown, hidden } = foldRecent(entries, all);
  return (
    <Pane aria-label="Applied automatically" scroll={false} head={<SectionHead title="Applied automatically" count={entries.length} sub="what VDP autopilot applied or tried lately (Settings ▸ Sending ▸ VDP autopilot)" />}>
      {entries.length ? (
        <>
          <ul className="divide-y divide-line border-t border-line" data-testid="vdp-autopilot-recent">
            {shown.map((e) => {
              const l = autopilotLabel({ state: e.state, at: e.at, detail: e.detail, draftId: e.draftId, url: e.url }, (iso) => `${dayLabel(iso, tz)} ${clock(iso, tz)}`);
              return (
                <li key={`${e.key}:${e.at}`} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2" data-state={e.state}>
                  <span className="min-w-0 flex-1">
                    <span className="font-bold text-fg">{e.companyName}</span> · {e.title}
                  </span>
                  <StatusBadge tone={l.tone} icon={e.state === 'applied' ? 'check' : 'error'}>
                    {l.text}
                  </StatusBadge>
                  {e.url ? <OpenInVdp url={e.url} label="Open" /> : null}
                  {e.draftId ? (
                    <Button size="sm" variant="quiet" onClick={() => onDraft(e.draftId!)}>
                      Details
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {hidden > 0 || all ? (
            <button type="button" onClick={() => setAll((x) => !x)} className="px-5 py-2 text-caption font-bold text-link hover:underline" data-testid="vdp-recent-more">
              {all ? 'Show fewer' : `Show all ${entries.length}`}
            </button>
          ) : null}
        </>
      ) : (
        <p className="border-t border-line px-5 py-3 text-caption text-muted">Nothing yet: it applies the items marked “autopilot can apply it” after the next VDP read.</p>
      )}
    </Pane>
  );
}
