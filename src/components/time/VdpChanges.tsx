'use client';
/**
 * VDP ▸ Changes (?view=vdp; D-60, the tree since D-63; three lanes since Daily Review phase 3): what goes to VDP, as
 * the kit LanePage like To log: lanes side by side from 1,100 px, stacked below.
 *
 *   Changes  (./VdpChangesLane.tsx) Company → VDP → items, calm: folded companies with their counts, at most four open,
 *            a People line per VDP (remove / add an AE), one line per item. Its one button: "Stage N ticked" (each
 *            ticked item, and what it needs first, becomes one Outbox item; nothing is sent)
 *   Staged   the items already in the Outbox. Its one button: "Review & push N" (the confirm lists them in push order;
 *            dry run records them)
 *   Sending  (./VdpSendingLane.tsx) one line per push, finished ones folded; the push runs, "Not pushed", staged
 *            changes no row shows, and what autopilot applied below
 *
 * A row's title opens its details in the docked panel (why, who applies it, its suggestion, what autopilot did). The
 * push runs in the background and follows through live events. Color marks state only: act, failed, AI.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { VdpCoveragePayload } from '@/contract';
import { api, type ApiError } from '@/client/api';
import { useApi } from '@/client/hooks';
import { toast } from '@/client/toast';
import { useDetails } from '@/components/deals/context-frame';
import { StatusBadge } from '@/components/domain';
import { LanePage, type Lane } from '@/components/kit';
import { useRightPanel } from '@/components/shell/panel';
import { Button, Dialog, useNow, useTimeZone } from '@/ui';
import { isStaleVdpDraft } from '@/engines/vdp/status';
import { adminQueue, adminTitle, draftsById, vdpReauthLabel } from './vdp-derive';
import { pushFailures, type PushFailure } from './vdp-changes-derive';
import { changeGroups, openCompanies, reviewPushLabel, sendingModel, stageLabel, stagedRows } from './vdp-lanes-derive';
import { pushableKeys, pushOrder, pushProgress, pushRequest, toggleRow, treeRows, type TreeRow } from './vdp-tree-derive';
import { activeRun, pushRunView } from './vdp-push-derive';
import { ChangesTree, type LaneCtx } from './VdpChangesLane';
import { VdpSendingBody } from './VdpSendingLane';
import { errorText } from '@/lib/error-text';

type Values = Record<string, Record<string, string>>;

export function VdpChanges({ cov, findAll }: { cov: VdpCoveragePayload; findAll?: ReactNode }) {
  const tz = useTimeZone();
  const now = useNow();
  const details = useDetails();
  const panel = useRightPanel();
  const outbox = useApi('getOutbox');
  const health = useApi('getHealth');
  const qc = useQueryClient();
  const byId = useMemo(() => draftsById(outbox.data?.admin.items ?? []), [outbox.data]);
  const rows = useMemo(() => treeRows(cov.tree, cov.push), [cov.tree, cov.push]);
  const [values, setValues] = useState<Values>({});
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [forms, setForms] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<Set<string> | null>(null);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [more, setMore] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  // 2026-11-13 audit C6: every item the last push could not send, with why, until you dismiss it (not a 6 s toast)
  const [notPushed, setNotPushed] = useState<PushFailure[]>([]);
  const pushable = useMemo(() => pushableKeys(rows, values), [rows, values]);
  // D-69 (VD-28): a live push waits for VDP's sign-in (a dry run records either way)
  const signedOut = cov.signIn === 'stale' && health.data?.dryRun === false;

  // the ticks follow the tree: a row that left (applied, gone) or can't go any more is unticked
  useEffect(() => {
    const live = new Set(pushable);
    setTicked((t) => (Array.from(t).every((x) => live.has(x)) ? t : new Set(Array.from(t).filter((x) => live.has(x)))));
  }, [pushable]);

  // My VDPs' "N missing" jumps here with ?focus=<vdp slug>: it force-opens its company, then scrolls there
  useEffect(() => {
    const f = new URLSearchParams(window.location.search).get('focus');
    if (!f) return;
    setFocus(f);
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector(`[data-vdp-node="${CSS.escape(f)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })));
  }, []);

  // staged VDP items no row shows (a change staged for something not open any more): still yours to Apply
  const referenced = new Set(rows.map((r) => r.step?.draftId ?? r.asset?.draftId).filter(Boolean));
  // a running push stages its items as it goes: those are its own (the Sending lane follows them), never "waiting for Apply"
  const running = activeRun(cov.pushes);
  const runningSince = running ? Date.parse(running.at) : null;
  const orphans = adminQueue(outbox.data?.admin.items ?? []).filter((i) => i.draft.destination.kind === 'action' && i.draft.destination.action.startsWith('vdp.') && !referenced.has(i.draft.id) && !(runningSince !== null && Date.parse(i.draft.createdAt) >= runningSince));

  const openDraft = (id: string) => {
    const d = byId.get(id);
    details.open({ kind: 'draft', id, label: d ? adminTitle(d) : 'VDP change' });
  };
  const openRow = (r: TreeRow) => details.open({ kind: 'vdp', id: r.ref ?? r.detailsKey, label: r.title });
  void panel;
  const setValue = (key: string, field: string, v: string) => setValues((x) => ({ ...x, [key]: { ...(x[key] ?? {}), [field]: v } }));
  const toggleForm = (key: string) => setForms((f) => (f.has(key) ? new Set(Array.from(f).filter((x) => x !== key)) : new Set([...f, key])));
  const stale = (draftId: string) => {
    const d = byId.get(draftId);
    return !!d && isStaleVdpDraft(d, now.getTime());
  };

  const discard = useMutation({
    mutationFn: (id: string) => api('rejectDraft', { params: { id }, body: { reason: 'Discarded: stale (still waiting after 14 days)' } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['outbox'] });
      void qc.invalidateQueries({ queryKey: ['deals'] });
      toast({ key: 'vdp-discard', tone: 'success', title: 'Discarded: nothing was sent' });
    },
    onError: (e: ApiError) => toast({ key: 'vdp-discard', tone: 'error', title: "Couldn't discard it", body: errorText(e, 200) }),
  });

  // "Stage N ticked": each ticked item (and what it needs first) becomes one Outbox item, in push order; nothing is sent
  const stage = useMutation({
    mutationFn: async (keys: ReadonlySet<string>) => {
      const todo = pushOrder(keys, rows, values).filter((x) => (x.row.step?.state ?? x.row.asset?.state) !== 'staged' && x.row.key);
      let ok = 0;
      const bad: string[] = [];
      for (const { row } of todo) {
        const typed = Object.fromEntries(Object.entries(values[row.key!] ?? {}).filter(([, v]) => v.trim() !== ''));
        try {
          await api('draftVdpUpdate', { body: { itemKey: row.key!, ...(Object.keys(typed).length ? { values: typed } : {}) } });
          ok++;
        } catch (e) {
          bad.push(`${row.title}: ${errorText(e as ApiError, 120)}`);
        }
      }
      return { ok, bad };
    },
    onSuccess: ({ ok, bad }) => {
      void qc.invalidateQueries({ queryKey: ['outbox'] });
      void qc.invalidateQueries({ queryKey: ['deals'] });
      setTicked(new Set());
      toast({ key: 'vdp-stage', tone: bad.length ? 'error' : 'success', title: `${ok} ${ok === 1 ? 'change' : 'changes'} staged`, body: bad.length ? `${bad.length} not staged. ${bad[0]}` : 'They are in Staged: review them, then push. Nothing is sent yet.' });
    },
  });

  const order = confirm ? pushOrder(confirm, rows, values) : [];
  const push = useMutation({
    mutationFn: (keys: Set<string>) => api('pushVdpChanges', { body: { items: pushRequest(keys, rows, values) } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['outbox'] });
      void qc.invalidateQueries({ queryKey: ['deals'] });
      setConfirm(null);
      setTicked(new Set());
      const ok = r.results.filter((x) => x.state !== 'failed' && x.state !== 'skipped').length;
      const bad = pushFailures(r.results, rows);
      setNotPushed(bad);
      const queued = r.results.some((x) => x.state === 'queued');
      toast({
        key: 'vdp-push',
        tone: bad.length ? 'error' : 'success',
        // 2026-11-16: a push runs in the background; the click only queues it (Sending follows it)
        title: queued ? `${r.dryRun ? 'Dry run' : 'Pushing'} ${ok} ${ok === 1 ? 'change' : 'changes'} ${r.dryRun ? 'in the background' : 'to VDP in the background'}` : r.dryRun ? `Dry run: ${ok} ${ok === 1 ? 'change' : 'changes'} recorded, nothing sent` : `${ok} ${ok === 1 ? 'change' : 'changes'} applied`,
        body: bad.length ? `${bad.length} not pushed: each is listed under Sending, with why.` : queued ? 'Sending follows it item by item: you can leave, it keeps going.' : r.dryRun ? 'Turn dry run off in Settings ▸ Sending to push for real.' : 'Each is read back; the rows follow along. The next VDP read closes them.',
      });
    },
    onError: (e: ApiError) => toast({ key: 'vdp-push', tone: 'error', title: "Couldn't push the changes", body: errorText(e, 200) }),
  });

  const groups = useMemo(() => changeGroups(rows, values), [rows, values]);
  const open = useMemo(() => openCompanies(groups, toggled, focus), [groups, toggled, focus]);
  const staged = useMemo(() => stagedRows(rows), [rows]);
  const sending = useMemo(() => sendingModel(cov), [cov]);
  const progress = pushProgress(cov.push, rows, now.getTime());
  const allOn = pushable.length > 0 && pushable.every((k) => ticked.has(k));
  const nChanges = groups.reduce((n, g) => n + g.toPush + g.needsYou, 0);
  const stageN = pushOrder(ticked, rows, values).filter((x) => (x.row.step?.state ?? x.row.asset?.state) !== 'staged').length;
  const stagedKeys = new Set(staged.map((r) => r.key!));
  const pushN = pushOrder(stagedKeys, rows, values).length;

  const ctx: LaneCtx = {
    cov,
    rows,
    values,
    ticked,
    forms,
    open,
    more,
    onToggleCompany: useCallback((id: string, o: boolean) => setToggled((t) => ({ ...t, [id]: o })), []),
    onMore: useCallback((k: string) => setMore((m) => new Set([...m, k])), []),
    onToggle: (r) => setTicked((t) => toggleRow(t, r, rows, values)),
    onValue: setValue,
    onForm: toggleForm,
    onStage: (r) => r.key && stage.mutate(new Set([r.key])),
    onOpen: openRow,
    staging: stage.isPending,
  };

  const lanes: Lane[] = [
    {
      id: 'changes',
      span: 'left',
      collapsed: !nChanges,
      header: {
        title: 'Changes',
        count: nChanges,
        action: (
          <Button size="sm" variant="primary" disabled={!stageN || stage.isPending} loading={stage.isPending} onClick={() => stage.mutate(new Set(ticked))} data-testid="vdp-stage">
            {stageLabel(ticked.size)}
          </Button>
        ),
      },
      body: (
        <div className="flex min-w-0 flex-col" data-testid="vdp-changes-lane">
          {pushable.length || findAll ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-2 text-caption text-muted">
              {pushable.length ? (
                <>
                  <span className="min-w-0 flex-1">{ticked.size ? `${ticked.size} of ${pushable.length} ticked` : `${pushable.length} ready: tick them, then stage`}</span>
                  <Button size="sm" variant="quiet" onClick={() => setTicked(allOn ? new Set() : new Set(pushable))} data-testid="vdp-tick-all">
                    {allOn ? 'Untick all' : 'Tick all'}
                  </Button>
                </>
              ) : null}
              {findAll}
            </div>
          ) : null}
          <ChangesTree groups={groups} ctx={ctx} />
        </div>
      ),
    },
    {
      id: 'staged',
      span: 'right',
      collapsed: !staged.length,
      header: {
        title: 'Staged',
        count: staged.length,
        action: (
          <Button
            size="sm"
            variant="primary"
            disabled={!pushN || !!running || signedOut}
            title={signedOut ? 'VDP’s sign-in is stale: a push would fail, so it waits for the re-auth' : running ? `VDP takes one push at a time: this waits for the push running now (${pushRunView(running).done} of ${running.nodes.length})` : undefined}
            onClick={() => setConfirm(stagedKeys)}
            data-testid="vdp-push"
          >
            {reviewPushLabel(pushN)}
          </Button>
        ),
      },
      body: (
        <div className="flex min-w-0 flex-col gap-1 px-3 py-3" data-testid="vdp-staged-lane">
          {progress ? <p className="text-caption text-muted tabular-nums">{progress}</p> : null}
          {signedOut ? (
            <p className="text-caption font-bold text-fg" data-testid="vdp-push-signin">
              {`${vdpReauthLabel()} first: a push needs a fresh VDP sign-in`}
            </p>
          ) : null}
          {staged.length ? (
            <ul className="flex min-w-0 flex-col">
              {staged.map((r) => {
                const id = r.step?.draftId ?? r.asset?.draftId ?? null;
                return (
                  <li key={r.id} className="flex min-h-9 min-w-0 items-center gap-2" data-staged={r.key}>
                    <button type="button" className="min-w-0 flex-1 truncate text-left text-body text-fg hover:underline" title={r.title} onClick={() => (id ? openDraft(id) : openRow(r))}>
                      {r.title}
                    </button>
                    {id && stale(id) ? (
                      <Button size="sm" variant="quiet" onClick={() => discard.mutate(id)} data-testid="vdp-stale">
                        Stale: discard
                      </Button>
                    ) : (
                      <StatusBadge tone="neutral">Staged</StatusBadge>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-caption text-muted">Nothing staged yet. Tick changes, then Stage them.</p>
          )}
          <p className="text-caption text-muted">Nothing is sent until you push.{cov.autopilot.on && cov.autopilot.queued ? ` Autopilot has ${cov.autopilot.queued} queued.` : ''}</p>
        </div>
      ),
    },
    {
      id: 'sending',
      span: 'right',
      collapsed: !sending.lines.length && !notPushed.length && !orphans.length,
      header: { title: 'Sending', count: sending.lines.length || undefined, failure: sending.failed ? `${sending.failed} failed` : notPushed.length ? `${notPushed.length} not pushed` : undefined },
      body: <VdpSendingBody cov={cov} model={sending} tz={tz} notPushed={notPushed} onDismissNotPushed={() => setNotPushed([])} orphans={orphans} stale={stale} onDraft={openDraft} onDiscard={(id) => discard.mutate(id)} />,
    },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid="vdp-changes">
      <LanePage lanes={lanes} label="VDP lanes" />
      <Dialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={`Push ${order.length} ${order.length === 1 ? 'change' : 'changes'} to VDP?`}
        description={health.data?.dryRun !== false ? 'Dry run is on: each is recorded with its exact payload (a new id shows as a placeholder), and nothing is sent.' : 'In this order, each written to VDP and read back; a new company’s or VDP’s id goes to the items under it. If one fails, what needs it is not pushed. Nothing is deleted, and no value is cleared.'}
        confirmLabel={`Push ${order.length}`}
        onConfirm={() => {
          if (confirm) push.mutate(confirm);
        }}
        busy={push.isPending}
      >
        <ol className="max-h-72 list-decimal space-y-1 overflow-y-auto pl-5 text-body" data-testid="vdp-push-order">
          {order.map(({ row, required }) => (
            <li key={row.id} className="min-w-0">
              <span className="font-bold">{row.title}</span>
              {required ? <span className="text-muted"> · needed first</span> : null}
              {row.step?.suggestion ? <span className="text-muted"> · {row.step.suggestion.line}</span> : null}
            </li>
          ))}
        </ol>
      </Dialog>
    </div>
  );
}
