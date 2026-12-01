"use client";

import { Download } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { AppShell, normalizeTab, type Tab } from "@/components/AppShell";
import { AccountPanel } from "@/components/AccountPanel";
import { Watchlist, type WatchlistActions } from "@/components/Watchlist";
import { WatchlistCard } from "@/components/WatchlistCard";
import { ContactsContext, type ContactsApi } from "@/components/contacts/context";
import { FeedbackContext, type RecordFeedback } from "@/components/feedback-context";
import { feedbackForStatus, mergeFeedback, readFeedback, recordFeedback, type FeedbackEvent } from "@/lib/feedback";
import { exclusionReason } from "@/lib/search/rank";
import { ContactDialog } from "@/components/contacts/ContactDialog";
import { NetworkingCard } from "@/components/contacts/NetworkingCard";
import { RecruiterDialog } from "@/components/contacts/RecruiterDialog";
import { RecruiterFinder } from "@/components/contacts/RecruiterFinder";
import { AddApplicationDialog } from "@/components/AddApplicationDialog";
import { ApplicationDialog, type ApplicationTab } from "@/components/ApplicationDialog";
import { ApplicationsPage } from "@/components/ApplicationsPage";
import { CareerIntelligence } from "@/components/CareerIntelligence";
import { DailyRunCard } from "@/components/DailyRunCard";
import { InterviewTracker } from "@/components/InterviewTracker";
import { JobCard } from "@/components/JobCard";
import { DetailContext, JobDetailDialog } from "@/components/JobDetailDialog";
import { Overview } from "@/components/Overview";
import { ResultFilters } from "@/components/ResultFilters";
import { ResumeManager } from "@/components/ResumeManager";
import { SearchFilters } from "@/components/SearchFilters";
import { SearchHistory } from "@/components/SearchHistory";
import { SettingsPanel } from "@/components/SettingsPanel";
import { StatusBanner } from "@/components/StatusBanner";
import { Notice, inputClass, secondaryButton } from "@/components/ui";
import { apiFetch } from "@/lib/api-fetch";
import { jobKey, mergeResumes, mergeSavedJobs, type AppData } from "@/lib/backup";
import { computeReminders } from "@/lib/applications";
import { useCloud } from "@/lib/cloud/use-cloud";
import { readApplications, stashRejected } from "@/lib/applications-load";
import { applicationsToCsv, jobsToCsv } from "@/lib/export";
import { sortJobs } from "@/lib/format";
import { profileSkills } from "@/lib/heuristics";
import { newId, uniqueName } from "@/lib/ids";
import { EMPTY_INTEL, clearHistory, clearSeen, mergeIntel, recordSearch, removeSearch, shrinkIntel } from "@/lib/history";
import { readIntel, stashIntel } from "@/lib/history-load";
import { computeOverview } from "@/lib/overview";
import { addSavedJob, findSaved, removeSavedJob, setSavedNotes, setSavedStatus, updateSavedJob } from "@/lib/saved";
import { likelyClosed } from "@/lib/job-quality";
import { DEFAULT_REFINE, RefineSchema, refineJobs, type RefineFilters } from "@/lib/refine";
import { FiltersSchema, PreferencesSchema, ResumeVersionsSchema } from "@/lib/schemas";
import { fillStructure, lacksStructure } from "@/lib/resume-sections";
import { nameFromFile } from "@/lib/storage";
import { deleteContact, linkApplication, linkJob, logActivity, markVerified, mergeContactStores, recordFind, removeActivity, saveContact, unlinkApplication, unlinkJob, updateContact } from "@/lib/contacts/model";
import { readContacts, stashContacts } from "@/lib/contacts/schema";
import { retryFailedSaves, useUnsavedKeys } from "@/lib/storage-health";
import { addSite, markChecked, mergeWatchlists, removeSite, updateSite } from "@/lib/watchlist/model";
import { readWatchlist, stashWatchlist } from "@/lib/watchlist/schema";
import { EMPTY_WATCHLIST, type WatchSite, type WatchlistStore } from "@/types/watchlist";
import { EMPTY_CONTACTS, type ContactsStore } from "@/types/contacts";
import { usePersistentState } from "@/lib/use-persistent-state";
import {
  DEFAULT_FILTERS,
  DEFAULT_PREFERENCES,
  type ApiError,
  type AppStatus,
  type Application,
  type ApplicationStatus,
  type CandidateProfile,
  type IntelStore,
  type Job,
  type ResumeVersion,
  type SavedJob,
  type SearchFilters as Filters,
  type SearchPreferences,
  type SearchResponse,
  type SortKey,
  type StoredResults,
} from "@/types/job";

/** Adapts a schema for usePersistentState: undefined marks stored data that does not fit. */
const check =
  <S extends z.ZodType>(schema: S) =>
  (value: unknown): z.infer<S> | undefined => {
    const r = schema.safeParse(value);
    return r.success ? r.data : undefined;
  };

/** Anything that changes a score. When it differs from the last search, the scores on screen are out of date. */
const scoreKeyOf = (v: ResumeVersion | null, prefs: SearchPreferences) => {
  if (!v) return "";
  const p = v.profile;
  return JSON.stringify([v.id, v.text.length, p.seniority, p.yearsOfExperience, ...profileSkills(p.skills).sort(), prefs.locations, prefs.minSalary, prefs.primaryRoles, prefs.secondaryRoles, prefs.weights ?? null, prefs.facts ?? null, prefs.transitionRoles ?? null, prefs.excludedRoles ?? null, p.education ?? null, p.certifications ?? null, p.certificationDetails ?? null]);
};

export default function Home() {
  const [tab, setTab, hydrated] = usePersistentState<Tab>("cmh:tab", "overview", normalizeTab);
  const [resumes, setResumes, , , resumesLost] = usePersistentState<ResumeVersion[]>("cmh:resumes", [], check(ResumeVersionsSchema));
  const [activeId, setActiveId] = usePersistentState<string | null>("cmh:activeResume", null, check(z.string().max(80).nullable()));
  const [filters, setFilters] = usePersistentState<Filters>("cmh:filters", DEFAULT_FILTERS, check(FiltersSchema));
  const [preferences, setPreferences] = usePersistentState<SearchPreferences>("cmh:preferences", DEFAULT_PREFERENCES, check(PreferencesSchema));
  const [results, setResults] = usePersistentState<StoredResults | null>("cmh:results", null);
  // Applications load one at a time, so one damaged entry never hides the rest.
  const [skipped, setSkipped] = useState(0);
  const [saved, setSaved, , , savedLost] = usePersistentState<SavedJob[]>("cmh:applications", [], (value) => {
    if (!Array.isArray(value)) return undefined;
    const { kept, rejected } = readApplications(value);
    if (rejected.length) {
      stashRejected(rejected);
      setSkipped(rejected.length);
    }
    return kept;
  });
  // What your searches have shown you. Read entry by entry, like applications.
  const [intelSkipped, setIntelSkipped] = useState(0);
  const [intel, setIntel, , , intelLost] = usePersistentState<IntelStore>("cmh:intel", EMPTY_INTEL, (value) => {
    const r = readIntel(value);
    if (!r) return undefined;
    if (r.rejected.length) {
      stashIntel(r.rejected);
      setIntelSkipped(r.rejected.length);
    }
    return r.store;
  }, shrinkIntel);
  // Recruiter and HR contacts, read entry by entry like applications.
  const [contactsSkipped, setContactsSkipped] = useState(0);
  const [contacts, setContacts, , , contactsLost] = usePersistentState<ContactsStore>("cmh:contacts", EMPTY_CONTACTS, (value) => {
    const r = readContacts(value);
    if (!r) return undefined;
    if (r.rejected.length) {
      stashContacts(r.rejected);
      setContactsSkipped(r.rejected.length);
    }
    return r.store;
  });
  // What happened to jobs you were shown. Recorded only; it never changes a score.
  const [feedback, setFeedback] = usePersistentState<FeedbackEvent[]>("cmh:feedback", [], readFeedback);
  const record = useCallback<RecordFeedback>((type, job, detail) => setFeedback((list) => recordFeedback(list, type, job, detail)), [setFeedback]);
  // Career sites you check by hand, read entry by entry like applications.
  const [watchSkipped, setWatchSkipped] = useState(0);
  const [watchlist, setWatchlist, , , watchLost] = usePersistentState<WatchlistStore>("cmh:watchlist", EMPTY_WATCHLIST, (value) => {
    const r = readWatchlist(value);
    if (!r) return undefined;
    if (r.rejected.length) {
      stashWatchlist(r.rejected);
      setWatchSkipped(r.rejected.length);
    }
    return r.store;
  });
  const [sort, setSort] = usePersistentState<SortKey>("cmh:sort", "score");
  const [refine, setRefine] = usePersistentState<RefineFilters>("cmh:refine", DEFAULT_REFINE, check(RefineSchema));
  const unsaved = useUnsavedKeys();
  // While something cannot be saved, keep trying, so it is saved as soon as space is freed.
  const stuck = unsaved.length > 0;
  useEffect(() => {
    if (!stuck) return;
    const t = setInterval(retryFailedSaves, 4000);
    return () => clearInterval(t);
  }, [stuck]);
  const recovered = resumesLost || savedLost || skipped > 0 || intelSkipped > 0 || intelLost || contactsSkipped > 0 || contactsLost || watchSkipped > 0 || watchLost;

  const [status, setStatus] = useState<AppStatus | null>(null);
  /** Why private features are unavailable, when the server says so. */
  const [locked, setLocked] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [detailJob, setDetailJob] = useState<Job | null>(null);
  const [openApp, setOpenApp] = useState<{ id: string; tab: ApplicationTab } | null>(null);
  const [adding, setAdding] = useState(false);

  // Profiles saved before work history existed get it read from their stored resume text. Nothing else changes.
  useEffect(() => {
    if (!hydrated || !resumes.some((r) => lacksStructure(r.profile))) return;
    setResumes((list) => list.map((r) => (lacksStructure(r.profile) ? { ...r, profile: fillStructure(r.profile, r.text) } : r)));
  }, [hydrated, resumes, setResumes]);

  // A new page starts at the top, not wherever the last one was scrolled to.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [tab]);

  const active = useMemo(() => resumes.find((r) => r.id === activeId) ?? resumes[0] ?? null, [resumes, activeId]);
  const profile: CandidateProfile | null = active?.profile ?? null;

  const savedByKey = useMemo(() => new Map(saved.map((s) => [jobKey(s.job), s])), [saved]);
  const statusOf = useCallback((job: Job) => savedByKey.get(jobKey(job))?.status ?? null, [savedByKey]);
  const refined = useMemo(() => (results ? refineJobs(results.jobs, refine, { statusOf }) : []), [results, refine, statusOf]);
  const sorted = useMemo(() => sortJobs(refined, sort), [refined, sort]);
  const closedCount = useMemo(() => (results ? results.jobs.filter((j) => likelyClosed(j).closed).length : 0), [results]);

  // Pagination. The page size resets whenever the search, the filters or the sort change.
  const PAGE_SIZE = 15;
  const pageKey = JSON.stringify([results?.searchedAt, refine, sort]);
  const [pager, setPager] = useState({ key: pageKey, count: PAGE_SIZE });
  const shownCount = pager.key === pageKey ? pager.count : PAGE_SIZE;
  const showMore = () => setPager({ key: pageKey, count: shownCount + PAGE_SIZE });

  const exportResults = () => {
    const blob = new Blob(["﻿", jobsToCsv(sorted, statusOf)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `career-match-hub-results-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const stats = useMemo(() => computeOverview(results, saved), [results, saved]);
  const stale = Boolean(results && active && results.profileKey !== scoreKeyOf(active, preferences));

  const search = useCallback(
    async (next?: Filters) => {
      const f = next ?? filters;
      setLoading(true);
      setSearchError(null);
      try {
        const res = await apiFetch("/api/search-jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filters: f, profile: active?.profile ?? null, resumeText: active?.text ?? null, preferences }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as Partial<ApiError> | null;
          throw new Error(body?.error || "The search failed. Try again.");
        }
        const data = (await res.json()) as SearchResponse;
        const at = new Date().toISOString();
        setResults({ ...data, filters: f, searchedAt: at, profileKey: scoreKeyOf(active, preferences) });
        setIntel((store) => recordSearch(store, { at, filters: f, response: data, resume: active }));
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : "The search failed. Try again.");
      } finally {
        setLoading(false);
      }
    },
    [filters, active, preferences, setResults, setIntel],
  );

  /* ----- saved jobs ----- */
  // `id` below is the tracked entry's own id. The cards and dialogs pass `saved.job.id`.
  const resumeRef = active ? { id: active.id, name: active.name } : null;
  const noteStatus = (job: Job | undefined, st: ApplicationStatus) => {
    const type = feedbackForStatus(st);
    if (job && type) record(type, job);
  };
  const saveJob = (job: Job, st: ApplicationStatus, appliedAt?: string | null) => {
    noteStatus(job, st);
    setSaved((list) => addSavedJob(list, job, st, new Date(), resumeRef, appliedAt));
  };
  const setJobStatus = (id: string, st: ApplicationStatus) => {
    noteStatus(saved.find((s) => s.job.id === id)?.job, st);
    setSaved((list) => setSavedStatus(list, id, st, new Date(), { resume: resumeRef }));
  };
  const setJobNotes = (id: string, notes: string) => setSaved((list) => setSavedNotes(list, id, notes));
  const removeJob = (id: string) => setSaved((list) => removeSavedJob(list, id));
  const updateApp = (id: string, change: (a: Application) => Application) => setSaved((list) => updateSavedJob(list, id, change));
  const moveApp = (id: string, st: ApplicationStatus, opts?: { rejectionReason?: string }) => {
    noteStatus(saved.find((s) => s.job.id === id)?.job, st);
    setSaved((list) => setSavedStatus(list, id, st, new Date(), { resume: resumeRef, ...opts }));
  };
  const openApplication = (id: string, tab: ApplicationTab = "details") => setOpenApp({ id, tab });
  const reminders = useMemo(() => computeReminders(saved), [saved]);
  const exportApplications = () => {
    const blob = new Blob(["﻿", applicationsToCsv(saved)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `career-match-hub-applications-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  /* ----- resume versions ----- */
  const addResume = (text: string, fileName: string | null, p: CandidateProfile) => {
    const id = newId();
    setResumes((list) => {
      const name = uniqueName(nameFromFile(fileName, `Resume ${list.length + 1}`), list.map((r) => r.name));
      return [...list, { id, name, text, fileName, uploadedAt: new Date().toISOString(), profile: p }].slice(0, 20);
    });
    setActiveId(id);
  };
  const renameResume = (id: string, name: string) => setResumes((list) => list.map((r) => (r.id === id ? { ...r, name: uniqueName(name, list.filter((x) => x.id !== id).map((x) => x.name)) } : r)));
  const deleteResume = (id: string) => {
    setResumes((list) => list.filter((r) => r.id !== id));
    if (active?.id === id) setActiveId(resumes.find((r) => r.id !== id)?.id ?? null);
  };
  const editProfile = (p: CandidateProfile) => active && setResumes((list) => list.map((r) => (r.id === active.id ? { ...r, profile: p } : r)));
  const rereadProfile = (id: string, p: CandidateProfile) => setResumes((list) => list.map((r) => (r.id === id ? { ...r, profile: p } : r)));

  /* ----- backup ----- */
  const appData: AppData = { resumes, activeResumeId: active?.id ?? null, filters, preferences, saved, intel, contacts, watchlist, feedback };

  // What cloud sync watches. Search filters are left out on purpose: they change constantly and are per device.
  const syncData = useMemo<AppData>(
    () => ({ resumes, activeResumeId: active?.id ?? null, filters: DEFAULT_FILTERS, preferences, saved, intel, contacts, watchlist, feedback }),
    [resumes, active, preferences, saved, intel, contacts, watchlist, feedback],
  );
  // Data arriving from the cloud. It never touches your search filters or your current results.
  const [cloudEpoch, setCloudEpoch] = useState(0);
  const applyCloud = (d: AppData) => {
    setCloudEpoch((n) => n + 1);
    setResumes(d.resumes);
    setActiveId((cur) => {
      const has = (id: string | null | undefined) => Boolean(id && d.resumes.some((r) => r.id === id));
      return has(d.activeResumeId) ? d.activeResumeId : has(cur) ? cur : (d.resumes[0]?.id ?? null);
    });
    setPreferences(d.preferences);
    setSaved(d.saved);
    setIntel(d.intel ?? EMPTY_INTEL);
    // An older cloud copy has no contacts. Never let that wipe the ones on this device.
    if (d.contacts) setContacts(d.contacts);
    if (d.watchlist) setWatchlist(d.watchlist);
    if (d.feedback) setFeedback(d.feedback);
  };
  const cloud = useCloud({ data: syncData, apply: applyCloud, updateIntel: setIntel, intel });

  // Asked again after signing in or out: only the owner is told what is connected.
  const signedInAs = cloud.user?.id ?? null;
  useEffect(() => {
    if (!cloud.ready) return;
    let live = true;
    apiFetch("/api/status")
      .then(async (r) => {
        const body = (await r.json().catch(() => null)) as (AppStatus & Partial<ApiError>) | null;
        if (!live) return;
        setStatus(r.ok ? body : null);
        setLocked(r.ok ? null : cloud.configured ? (body?.error ?? "Sign in to use this site.") : "This site has no sign-in set up, so searching is off.");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [cloud.ready, cloud.configured, signedInAs]);

  /* ----- recruiter and HR contacts ----- */
  const contactsRef = useRef(contacts);
  useEffect(() => {
    contactsRef.current = contacts;
  });
  const [finderJob, setFinderJob] = useState<Job | null>(null);
  const [contactId, setContactId] = useState<string | null>(null);
  const getToken = cloud.accessToken;
  const aiAvailable = status?.ai ?? false;
  const contactsApi = useMemo<ContactsApi>(() => {
    const apply = (fn: (s: ContactsStore) => ContactsStore) => {
      const next = fn(contactsRef.current);
      contactsRef.current = next;
      setContacts(next);
    };
    const save = (c: Parameters<typeof saveContact>[1]) => {
      const r = saveContact(contactsRef.current, c);
      contactsRef.current = r.store;
      setContacts(r.store);
      return r;
    };
    return {
      store: contacts,
      saveCandidate: save,
      addManual: save,
      update: (id, patch) => apply((s) => updateContact(s, id, patch)),
      remove: (id) => apply((s) => deleteContact(s, id)),
      verify: (id) => apply((s) => markVerified(s, id)),
      log: (id, a) => apply((s) => logActivity(s, id, a)),
      removeActivity: (id, aid) => apply((s) => removeActivity(s, id, aid)),
      linkApp: (id, jobId, link) => apply((s) => linkApplication(s, id, jobId, link)),
      unlinkApp: (id, jobId) => apply((s) => unlinkApplication(s, id, jobId)),
      linkJob: (id, link) => apply((s) => linkJob(s, id, link)),
      unlinkJob: (id, key) => apply((s) => unlinkJob(s, id, key)),
      recordFind: (f) => apply((s) => recordFind(s, f)),
      openFinder: setFinderJob,
      openContact: setContactId,
      profile: active?.profile ?? null,
      resumeText: active?.text ?? "",
      aiAvailable,
      webSearchAvailable: status?.recruiterWebSearch ?? false,
      descriptionFor: (key) => [...saved.map((a) => a.job), ...(results?.jobs ?? [])].find((j) => jobKey(j) === key)?.description ?? "",
      getToken,
      applications: saved,
    };
  }, [contacts, setContacts, active, aiAvailable, status, getToken, saved, results]);
  /* ----- career site watchlist ----- */
  const [logSite, setLogSite] = useState<WatchSite | null>(null);
  const watchRef = useRef(watchlist);
  useEffect(() => {
    watchRef.current = watchlist;
  });
  const watchActions = useMemo<WatchlistActions>(
    () => ({
      add: (input) => {
        // Decided now, from the latest list, so the form can show the problem straight away.
        const r = addSite(watchRef.current, input);
        if (!r.ok) return r.error;
        watchRef.current = r.store;
        setWatchlist(r.store);
        return null;
      },
      update: (id, patch) => setWatchlist((s) => updateSite(s, id, patch)),
      remove: (id) => setWatchlist((s) => removeSite(s, id)),
      markChecked: (id) => setWatchlist((s) => markChecked(s, id)),
    }),
    [setWatchlist],
  );
  const finderJobs = useMemo(() => [...saved.map((a) => a.job), ...(results?.jobs ?? [])], [saved, results]);
  const importData = (d: AppData, mode: "merge" | "replace") => {
    if (mode === "merge") {
      setSaved((list) => mergeSavedJobs(list, d.saved));
      setResumes((list) => mergeResumes(list, d.resumes));
      if (d.intel) setIntel((store) => mergeIntel(store, d.intel!));
      if (d.contacts) setContacts((store) => mergeContactStores(store, d.contacts!));
      if (d.watchlist) setWatchlist((store) => mergeWatchlists(store, d.watchlist!));
      if (d.feedback) setFeedback((list) => mergeFeedback(list, d.feedback!));
      if (!active && d.resumes[0]) setActiveId(d.activeResumeId ?? d.resumes[0].id);
      return;
    }
    if (d.feedback) setFeedback(d.feedback);
    setResumes(d.resumes);
    setActiveId(d.activeResumeId ?? d.resumes[0]?.id ?? null);
    setFilters(d.filters);
    setPreferences(d.preferences);
    setSaved(mergeSavedJobs([], d.saved));
    // A backup from before search history existed leaves the history you have now alone.
    if (d.intel) setIntel(d.intel);
    if (d.contacts) setContacts(d.contacts);
    if (d.watchlist) setWatchlist(d.watchlist);
    setResults(null);
  };
  const savePreferences = (p: SearchPreferences) => {
    setPreferences(p);
    setFilters((f) => ({ ...f, minSalary: p.minSalary }));
  };

  const pickRole = (role: string) => {
    setFilters((f) => ({ ...f, query: role }));
    setTab("discover");
  };

  const provider = results ? results.provider : status?.jobProvider;

  const keepCheckedJob = (job: Job) => {
    const replace = (list: Job[]) => list.map((j) => (j.id === job.id ? job : j));
    setResults((r) => (r ? { ...r, jobs: replace(r.jobs), ...(r.excluded ? { excluded: replace(r.excluded) } : {}) } : r));
    setSaved((list) => list.map((s) => (s.job.id === job.id ? { ...s, job } : s)));
  };
  const detailContext = { resume: active, resumes, aiAvailable: status?.ai ?? false, onNotes: setJobNotes, preferences, onJobChecked: keepCheckedJob };

  return (
    <FeedbackContext.Provider value={record}>
    <ContactsContext.Provider value={contactsApi}>
    <DetailContext.Provider value={detailContext}>
    <AppShell tab={tab} onTab={setTab} counts={{ applications: saved.length, interviews: saved.reduce((n, a) => n + (a.interviews ?? []).filter((i) => i.status === "Scheduled").length, 0) }} status={<StatusBanner status={status} results={results} locked={locked} />}>
      {unsaved.length > 0 && (
        <Notice tone="error">
          Your browser has no room left, so recent changes are <strong>not being saved</strong> and would be lost if you closed this page. Export a backup now, then free space by deleting upgrade copies in Settings or old search history.{" "}
          <button type="button" className="font-semibold underline" onClick={() => setTab("settings")}>
            Open Settings
          </button>{" "}
          <button type="button" className="font-semibold underline" onClick={retryFailedSaves}>
            Try saving again
          </button>
          . It retries by itself every few seconds.
        </Notice>
      )}

      {recovered && (
        <Notice tone="warn">
          Some saved data could not be read, so it was set aside instead of deleted.{" "}
          <button type="button" className="font-semibold underline" onClick={() => setTab("settings")}>
            Open Settings
          </button>
        </Notice>
      )}

      <main className="flex-1" aria-busy={!hydrated}>
        {!hydrated ? null : tab === "overview" ? (
          <Overview stats={stats} resumeName={active?.name ?? null} provider={provider} hasSearched={Boolean(results)} onOpenJob={setDetailJob} onOpenApplication={openApplication} onGo={setTab} extra={
              <>
                {cloud.latestRun ? <DailyRunCard run={cloud.latestRun} /> : null}
                <WatchlistCard store={watchlist} onGo={() => setTab("watchlist")} />
                <NetworkingCard onGo={() => setTab("recruiters")} />
              </>
            }
          />
        ) : tab === "profile" ? (
          <ResumeManager
            versions={resumes}
            active={active}
            onAdd={addResume}
            onSelect={setActiveId}
            onRename={renameResume}
            onDelete={deleteResume}
            onProfileChange={editProfile}
            onReread={rereadProfile}
            onPickRole={pickRole}
            useAi={status?.ai ?? false}
          />
        ) : tab === "discover" ? (
          <div className="space-y-5">
            <div>
              <h1 className="font-display text-2xl font-bold tracking-tight">Discover jobs</h1>
              {resumes.length > 1 && (
                <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                  <label htmlFor="match-resume" className="font-medium">
                    Match against
                  </label>
                  <select id="match-resume" value={active?.id ?? ""} onChange={(e) => setActiveId(e.target.value)} className={`${inputClass} w-auto py-1.5`}>
                    {resumes.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            {!profile && (
              <Notice tone="info">
                No resume yet, so jobs will not get match scores.{" "}
                <button type="button" className="font-semibold underline" onClick={() => setTab("profile")}>
                  Add your resume
                </button>
              </Notice>
            )}
            <SearchFilters
              filters={filters}
              onChange={setFilters}
              onSearch={() => void search()}
              loading={loading}
              suggestions={[...new Set([...(profile?.recommendedRoles ?? []), ...preferences.primaryRoles, ...preferences.secondaryRoles])]}
              locations={preferences.locations}
            />
            {searchError && <Notice tone="error">{searchError}</Notice>}
            {results && (
              <section aria-label="Search results" className="space-y-4" aria-busy={loading}>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h2 className="font-display text-xl font-semibold">
                      {results.jobs.length} {results.jobs.length === 1 ? "job" : "jobs"} found
                    </h2>
                    <p className="text-sm text-muted">
                      {results.filters.query || "All roles"} in {results.filters.location}
                      {results.scoring === "ai" || results.scoring === "mixed" ? ". Top matches reviewed by Claude." : results.scoring === "heuristic" ? ". Scored by the rule-based engine." : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-sm">
                    <label htmlFor="sort" className="whitespace-nowrap font-medium">
                      Sort by
                    </label>
                    <select id="sort" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className={`${inputClass} w-auto py-1.5`}>
                      <option value="score">Highest match</option>
                      <option value="newest">Newest</option>
                      <option value="salary">Highest salary</option>
                      <option value="company">Company A to Z</option>
                    </select>
                    <button type="button" className={secondaryButton} onClick={exportResults} disabled={sorted.length === 0}>
                      <Download className="size-4" aria-hidden /> Export CSV
                    </button>
                  </div>
                </div>
                {results.sources && results.sources.length > 0 && (
                  <p className="text-sm text-muted">
                    Job sources: {results.sources.map((s) => `${s.id === "adzuna" ? "Adzuna" : "JSearch"} ${s.status === "ok" ? `returned ${s.count}` : "failed"}`).join(", ")}.
                  </p>
                )}
                {results.warnings.map((w) => (
                  <Notice key={w} tone="warn">
                    {w}
                  </Notice>
                ))}
                {stale && (
                  <Notice tone="info">
                    Your resume, skills or preferences changed after this search, so these scores are out of date.{" "}
                    <button type="button" className="font-semibold underline" onClick={() => void search(results.filters)} disabled={loading}>
                      {loading ? "Updating" : "Update scores"}
                    </button>
                  </Notice>
                )}
                {results.jobs.length > 0 && <ResultFilters value={refine} onChange={setRefine} total={results.jobs.length} shown={sorted.length} closedCount={closedCount} />}
                {sorted.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line px-6 py-12">
                    {results.jobs.length > 0 ? (
                      <>
                        <h3 className="font-display text-lg font-semibold">No jobs match your filters</h3>
                        <p className="mt-2 max-w-prose text-sm text-muted">
                          {results.jobs.length} {results.jobs.length === 1 ? "job was" : "jobs were"} found, and your filters hide all of them.
                        </p>
                        <button type="button" className={`${secondaryButton} mt-4`} onClick={() => setRefine(DEFAULT_REFINE)}>
                          Clear filters
                        </button>
                      </>
                    ) : results.mode === "unconfigured" ? (
                      <>
                        <h3 className="font-display text-lg font-semibold">No job source is connected</h3>
                        <p className="mt-2 max-w-prose text-sm text-muted">This site does not invent job listings. Add ADZUNA_APP_ID and ADZUNA_APP_KEY, or RAPIDAPI_KEY, in the deployment settings to search real postings.</p>
                      </>
                    ) : (
                      <>
                        <h3 className="font-display text-lg font-semibold">No jobs matched these filters</h3>
                        <p className="mt-2 max-w-prose text-sm text-muted">Try a broader title, set the category to All, or switch the work mode and employment type back to All. Postings that state a salary under your minimum are hidden.</p>
                      </>
                    )}
                  </div>
                ) : (
                  <>
                    <ul className="space-y-4">
                      {sorted.slice(0, shownCount).map((job) => (
                        <li key={job.id}>
                          <JobCard job={job} saved={findSaved(saved, job)} onSave={saveJob} onStatus={setJobStatus} onRemove={removeJob} />
                        </li>
                      ))}
                    </ul>
                    <div className="flex flex-col items-center gap-2 pt-2">
                      <p className="text-sm text-muted" aria-live="polite">
                        Showing {Math.min(shownCount, sorted.length)} of {sorted.length}
                      </p>
                      {shownCount < sorted.length && (
                        <button type="button" className={secondaryButton} onClick={showMore}>
                          Show {Math.min(PAGE_SIZE, sorted.length - shownCount)} more
                        </button>
                      )}
                    </div>
                  </>
                )}
                {results.excluded && results.excluded.length > 0 && (
                  <details className="rounded-xl border border-line p-4">
                    <summary className="cursor-pointer text-sm font-semibold">
                      {results.excluded.length} excluded: not eligible or closed
                    </summary>
                    <ul className="mt-4 space-y-4">
                      {results.excluded.map((job) => (
                        <li key={job.id} className="space-y-2">
                          <p className="text-sm text-warn">{exclusionReason(job)}</p>
                          <JobCard job={job} saved={findSaved(saved, job)} onSave={saveJob} onStatus={setJobStatus} onRemove={removeJob} />
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </section>
            )}
          </div>
        ) : tab === "watchlist" ? (
          <Watchlist store={watchlist} preferences={preferences} actions={watchActions} onLog={setLogSite} />
        ) : tab === "recruiters" ? (
          <RecruiterFinder jobs={finderJobs} />
        ) : tab === "intelligence" ? (
          <CareerIntelligence
            intel={intel}
            applications={saved}
            skills={profile ? profileSkills(profile.skills) : []}
            roles={[...preferences.primaryRoles, ...preferences.secondaryRoles]}
            hasResume={Boolean(profile)}
            onGo={setTab}
            contacts={contacts.contacts}
            feedback={feedback}
          />
        ) : tab === "history" ? (
          <SearchHistory
            intel={intel}
            onRun={(f) => {
              setFilters(f);
              setTab("discover");
              void search(f);
            }}
            onRemove={(id) => setIntel((s) => removeSearch(s, id))}
            onClearSearches={() => setIntel((s) => clearHistory(s))}
            onForgetAll={() => setIntel(clearSeen())}
            onGo={setTab}
          />
        ) : tab === "interviews" ? (
          <InterviewTracker items={saved} onOpen={openApplication} onGoApplications={() => setTab("applications")} />
        ) : tab === "settings" ? (
          <SettingsPanel key={cloudEpoch} data={appData} recovered={recovered} onSavePreferences={savePreferences} onImport={importData} account={<AccountPanel cloud={cloud} />} />
        ) : (
          <ApplicationsPage items={saved} reminders={reminders} onOpen={openApplication} onMove={moveApp} onAdd={() => setAdding(true)} onExport={exportApplications} onGoDiscover={() => setTab("discover")} />
        )}
      </main>

      {openApp && saved.find((a) => a.job.id === openApp.id) && (
        <ApplicationDialog
          key={openApp.id}
          app={saved.find((a) => a.job.id === openApp.id)!}
          initialTab={openApp.tab}
          onUpdate={updateApp}
          onMove={moveApp}
          onRemove={(id) => {
            removeJob(id);
            setOpenApp(null);
          }}
          onClose={() => setOpenApp(null)}
        />
      )}
      {logSite && (
        <AddApplicationDialog
          initial={{ company: logSite.category === "Crown corporation" || logSite.category === "Private company" ? logSite.name.replace(/ careers$/i, "") : "" }}
          findExisting={(job) => findSaved(saved, job)}
          onCreate={(job, st, appliedAt) => {
            saveJob(job, st, appliedAt);
            setOpenApp({ id: job.id, tab: "details" });
          }}
          onOpenExisting={(id) => setOpenApp({ id, tab: "details" })}
          onClose={() => setLogSite(null)}
        />
      )}
      {adding && (
        <AddApplicationDialog
          findExisting={(job) => findSaved(saved, job)}
          onCreate={(job, st, appliedAt) => {
            saveJob(job, st, appliedAt);
            setOpenApp({ id: job.id, tab: "details" });
          }}
          onOpenExisting={(id) => setOpenApp({ id, tab: "details" })}
          onClose={() => setAdding(false)}
        />
      )}
      {finderJob && <RecruiterDialog job={finderJob} onClose={() => setFinderJob(null)} />}
      {contactId && <ContactDialog id={contactId} onClose={() => setContactId(null)} />}
      {detailJob && (
        <JobDetailDialog
          job={detailJob}
          saved={findSaved(saved, detailJob)}
          onSave={saveJob}
          onStatus={setJobStatus}
          onRemove={removeJob}
          onClose={() => setDetailJob(null)}
        />
      )}
    </AppShell>
    </DetailContext.Provider>
    </ContactsContext.Provider>
    </FeedbackContext.Provider>
  );
}
