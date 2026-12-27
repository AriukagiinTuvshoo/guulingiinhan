'use client';

import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Archive,
  ArrowLeft,
  Camera,
  Check,
  FileText,
  GitMerge,
  LayoutDashboard,
  ArrowUpRight,
  ChevronRight,
  CircleUserRound,
  History,
  Inbox,
  Network,
  Settings2,
  TreeDeciduous,
  UserPlus,
  Link2,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { ApiError, api, Family, Person, personName, TreeData } from '../../lib/api';
import { findDuplicatePeople } from '../../lib/duplicates';
import { announcePhotoChange, IMAGE_ACCEPT, preparePortraitUpload } from '../../lib/image-upload';
import ProfilePhoto from '../profile-photo';
import AdminAnnouncements from '../admin-announcements';
import SharedAncestryReview from '../shared-ancestry-review';
import SmartDateInput, { normalizeFlexibleDate } from '../smart-date-input';
import { ThemePicker } from '../theme-picker';
import { MongolianOrnamentBand } from '../mongolian-ornament-band';
import '../../app/admin/admin-v3.css';

type AdminTab = 'overview' | 'ancestry' | 'people' | 'members' | 'content' | 'settings' | 'archive';

type GlobalAdminAccount = {
  id: string;
  display_name: string;
  email: string | null;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'MODERATOR';
  is_active: boolean;
};

type GlobalUserRow = {
  id: string;
  display_name: string;
  email: string | null;
  is_active: boolean;
  email_verified_at?: string | null;
};

type PendingRootConnection = {
  family_id: string;
  family_name: string | null;
  status: string;
  person_id: string;
  person_name: string;
  target_person_id: string;
  target_name: string;
  relationship_type: string;
  requested_by_name: string | null;
  requested_at: string | null;
};
type PeopleFilter = 'all' | 'incomplete' | 'unconnected';

type AuditEntry = {
  id: string;
  action: string;
  target_type: string;
  created_at: string;
};

type MemberRow = {
  user_id: string;
  display_name?: string;
  email?: string | null;
  role: string;
};

type TrashItem = {
  id: string;
  person_id: string;
  first_name: string;
  last_name: string;
  deleted_at: string;
};

type TrashPageData = {
  items: TrashItem[];
  total: number;
};

type InvitationRow = {
  id: string;
  email: string;
  role: string;
  expires_at: string;
};

type PendingDiff = {
  personId: string;
  personLabel: string;
  summary: string;
  prevPayload: Record<string, unknown>;
  nextPayload: Record<string, unknown>;
};

type GuidedOnboardingRelative = {
  relation: string;
  first_name: string;
  last_name?: string;
  gender?: string;
  birth_date?: string | null;
  email?: string | null;
};

type GuidedOnboardingRequest = {
  id: string;
  request_kind?: 'onboarding' | 'relatives';
  user_id: string;
  user_email?: string | null;
  user_display_name?: string | null;
  first_name: string;
  last_name: string;
  gender: string;
  claimed_generation?: number | null;
  branch_name?: string | null;
  anchor_name?: string | null;
  relatives: GuidedOnboardingRelative[];
  user_note?: string;
  created_at: string;
};

type GlobalFamilyRow = {
  id: string;
  name: string;
  member_count?: number;
  person_count?: number;
  archived_at?: string | null;
  created_at?: string;
};

type MergeCandidatePerson = {
  id: string;
  name: string;
  birth_year: number | null;
  has_account: boolean;
};

type MergeSourceFamily = {
  id: string;
  name: string;
  person_count: number;
  member_count: number;
  persons: MergeCandidatePerson[];
};

type MergeCandidatesData = {
  target_family: {
    id: string;
    name: string;
    persons: MergeCandidatePerson[];
  } | null;
  source_families: MergeSourceFamily[];
};

type MergeMode = 'attach_child' | 'merge_duplicate' | 'attach_spouse' | 'bridge_parent';

const TEMP_ARCHIVE_KEY_PREFIX = 'guulin-temp-archive-v1:';

function completenessScore(p: Person): number {
  let score = 20; // name exists
  if (p.gender && p.gender !== 'unknown') score += 20;
  if (p.birth_date) score += 20;
  if (p.profile_photo_url) score += 20;
  if (p.short_description && p.short_description.trim().length > 2) score += 20;
  return score;
}

function genderLabel(g: string) {
  if (g === 'male') return 'Эрэгтэй';
  if (g === 'female') return 'Эмэгтэй';
  return 'Тодорхойгүй';
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  'person.created': 'Шинэ хүн бүртгэсэн',
  'person.updated': 'Хүний мэдээлэл зассан',
  'person.deleted': 'Хүн устгасан',
  'person.restored': 'Хүнийг сэргээсэн',
  'relationship.parent_child.created': 'Эцэг/эх — хүүхдийн холбоос нэмсэн',
  'relationship.parent_child.deleted': 'Эцэг/эх — хүүхдийн холбоос салгасан',
  'marriage.created': 'Гэрлэлтийн холбоос нэмсэн',
  'marriage.deleted': 'Гэрлэлтийн холбоос салгасан',
  'member.role_updated': 'Гишүүний эрх шинэчилсэн',
  'invitation.created': 'Шинэ урилга илгээсэн',
  'clan.onboarding.submitted': 'Шинэ гишүүн элсэлтийн асуумж илгээсэн',
  'clan.onboarding.approved': 'Шинэ гишүүний хүсэлт баталсан',
  'clan.onboarding.rejected': 'Шинэ гишүүний хүсэлт татгалзсан',
  'clan.onboarding.banned': 'Хуурамч аккаунт хаасан (Ban)',
  'clan.relatives.submitted': 'Ойрын төрөл нэмэх хүсэлт илгээсэн',
  'clan.relatives.approved': 'Ойрын төрлийн хүсэлт баталсан',
  'clan.family.merged': 'Бүртгэлтэй гэр бүлийг эх модонд нэгтгэсэн',
  'admin.shared_donation_info_saved': 'Хандивын дансны мэдээлэл шинэчилсэн',
  'admin.user_deleted': 'Аккаунт устгасан',
  'admin.family_archived': 'Гэр бүлийн орчин устгасан',
  'admin.user_blocked': 'Аккаунт хаасан (Ban)',
  'admin.user_activated': 'Аккаунт сэргээсэн',
  'admin.person_merged': 'Давхардсан хүн нэгтгэсэн',
  'admin.family_exported': 'Бүрэн нөөцлөлт татсан',
  'onboarding.completed': 'Анхны бүртгэл дуусгасан',
  'admin.family_workspace_viewed': 'Удирдлагын төв нээсэн',
  'chat.message_sent': 'Гэр бүлийн чатад зурвас бичсэн',
};

const AUDIT_TARGET_LABELS: Record<string, string> = {
  person: 'Хүн',
  family: 'Гэр бүл',
  user: 'Аккаунт',
  tree_join_request: 'Нэгдэх хүсэлт',
  parent_child_relationship: 'Эцэг/эх-хүүхэд',
  marriage: 'Гэрлэлт',
  invitation: 'Урилга',
  shared_donation_info: 'Хандивын данс',
  chat_message: 'Зурвас',
};

function auditActionLabel(action: string) {
  return AUDIT_ACTION_LABELS[action] || action;
}

function auditTargetLabel(targetType: string) {
  return AUDIT_TARGET_LABELS[targetType] || targetType;
}

function FamilyAdminGate() {
  const id = useSearchParams().get('family');
  return id ? <FamilyAdminHome key={id} id={id} /> : <AccessDenied />;
}

function AccessDenied() {
  return <div className="adv3-content"><div className="hush-empty">
    <h2>Удирдах эрх шаардлагатай</h2>
    <p>Та өөрийн гэр бүлийн мэдээллийг ургийн модноос харж болно.</p>
    <Link href="/tree" className="adv3-btn is-primary">Ургийн мод руу буцах</Link>
  </div></div>;
}

type FamilyAccess = { owner: boolean; scopes: string[] };
type FamilyEvent = { id: string; action: string; created_at: string };
const familyTools = [
  ['people', 'manage_people', 'Хүмүүс'],
  ['members', 'manage_members', 'Гишүүд ба урилга'],
  ['content', 'manage_content', 'Агуулга'],
  ['settings', 'manage_settings', 'Гэр бүлийн тохиргоо'],
  ['trash', 'manage_trash', 'Хогийн сав'],
  ['permissions', 'owner', 'Админ эрх'],
] as const;

function FamilyAdminHome({ id }: { id: string }) {
  const [access, setAccess] = useState<FamilyAccess>();
  const [events, setEvents] = useState<FamilyEvent[]>();
  const [error, setError] = useState('');
  const family = encodeURIComponent(id);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const root = `/families/${family}`;
      const rights = await api<FamilyAccess>(`${root}/admin-access`, { signal });
      if (signal.aborted) return;
      setAccess(rights);
      if (rights.scopes.includes('view_audit')) {
        const rows = await api<FamilyEvent[]>(`${root}/audit`, { signal });
        if (!signal.aborted) setEvents(rows);
      }
    }
    void load().catch((err) => {
      if (signal.aborted) return;
      if (err instanceof ApiError && [403, 404].includes(err.status)) setAccess({ owner: false, scopes: [] });
      else setError('Мэдээллийг ачаалж чадсангүй. Дахин оролдоно уу.');
    });
    return () => controller.abort();
  }, [family]);
  if (!access) return error ? <p role="alert">{error}</p> : <p role="status">Эрх шалгаж байна…</p>;
  if (!access.owner && !access.scopes.length) return <AccessDenied />;
  return <main className="admin-console">
    <header className="admin-console__header">
      <h1>Удирдлага</h1>
      <Link href={`/tree?family=${family}`}>Ургийн мод</Link>
    </header>
    <section className="admin-console__content">
      <nav className="family-admin-tools" aria-label="Гэр бүлийн удирдлага">
        {familyTools.filter(([, scope]) => scope === 'owner' ? access.owner : access.scopes.includes(scope))
          .map(([path, , label]) => <Link key={path} href={`/admin/${path}?family=${family}`}>{label}</Link>)}
      </nav>
      <h2>Үйлдлийн бүртгэл</h2>
      {error ? <p role="alert">{error}</p> : !access.scopes.includes('view_audit')
        ? <p>Үйлдлийн бүртгэл харах эрхгүй.</p>
        : !events ? <p role="status">Ачаалж байна…</p>
        : !events.length ? <p>Бүртгэл алга.</p>
        : <ul className="admin-console__audit">{events.map(row => <li key={row.id}>
          <strong>{auditActionLabel(row.action)}</strong>
          <time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString('mn-MN')}</time>
        </li>)}</ul>}
    </section>
  </main>;
}

export default function AdminV3Workspace() {
  const router = useRouter();
  const [tab, setTab] = useState<AdminTab>('overview');
  const [requestsReady, setRequestsReady] = useState<boolean | null>(null);
  const [familyUnavailable, setFamilyUnavailable] = useState(false);
  const [auditUnavailable, setAuditUnavailable] = useState(false);
  const [gateError, setGateError] = useState(false);
  const [expandedAudit, setExpandedAudit] = useState(false);
  const loadRevision = useRef(0);
  const editorRef = useRef<HTMLFormElement>(null);
  const [adminIdentity, setAdminIdentity] = useState<{ id: string; email?: string | null; role: string } | null>(null);
  const [adminGateChecked, setAdminGateChecked] = useState(false);
  const [globalAdmins, setGlobalAdmins] = useState<GlobalAdminAccount[]>([]);
  const [globalUsers, setGlobalUsers] = useState<GlobalUserRow[]>([]);
  const [globalFamilies, setGlobalFamilies] = useState<GlobalFamilyRow[]>([]);
  const [onboardingRequests, setOnboardingRequests] = useState<GuidedOnboardingRequest[]>([]);
  const [onboardingApiAvailable, setOnboardingApiAvailable] = useState(true);
  const [userSearch, setUserSearch] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | 'active' | 'banned'>('all');
  const [donationForm, setDonationForm] = useState({
    title: '',
    purpose: '',
    bank_name: '',
    account_name: '',
    account_number: '',
    currency: 'MNT',
    qr_image_url: '' as string | null,
    is_published: false,
  });
  const [donationSaving, setDonationSaving] = useState(false);
  const [mergeCandidates, setMergeCandidates] = useState<MergeCandidatesData | null>(null);
  const [mergeSourceFamilyId, setMergeSourceFamilyId] = useState('');
  const [mergeSourcePersonId, setMergeSourcePersonId] = useState('');
  const [mergeTargetPersonId, setMergeTargetPersonId] = useState('');
  const [mergeMode, setMergeMode] = useState<MergeMode>('attach_child');
  const [bridgeLastName, setBridgeLastName] = useState('');
  const [bridgeFirstName, setBridgeFirstName] = useState('');
  const [bridgeGender, setBridgeGender] = useState<'male' | 'female' | 'unknown'>('male');
  const [bridgeEmail, setBridgeEmail] = useState('');
  const [mergeBusy, setMergeBusy] = useState(false);
  const [grantUserId, setGrantUserId] = useState('');
  const [grantRole, setGrantRole] = useState<'ADMIN' | 'MODERATOR'>('ADMIN');
  const [pendingConnections, setPendingConnections] = useState<PendingRootConnection[]>([]);
  const [families, setFamilies] = useState<Family[]>([]);
  const [familyId, setFamilyId] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [tree, setTree] = useState<TreeData | null>(null);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [adminGrants, setAdminGrants] = useState<{ user_id: string; display_name: string; role: string; scopes: string[] }[]>([]);
  const [grantSavingUserId, setGrantSavingUserId] = useState('');
  const [audits, setAudits] = useState<AuditEntry[]>([]);
  const [trashItems, setTrashItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // People filter, search & direct editor state
  const [peopleFilter, setPeopleFilter] = useState<PeopleFilter>('all');
  const [search, setSearch] = useState('');
  const [editingPerson, setEditingPerson] = useState<Person | null>(null);
  const [editForm, setEditForm] = useState({
    first_name: '',
    last_name: '',
    gender: 'unknown',
    birth_date: '',
    birth_place: '',
    is_alive: true,
    short_description: '',
  });
  const [pendingDiff, setPendingDiff] = useState<PendingDiff | null>(null);
  const [saving, setSaving] = useState(false);

  // Add New Person inline panel
  const [showAddPerson, setShowAddPerson] = useState(false);
  const [newPersonForm, setNewPersonForm] = useState({
    first_name: '',
    last_name: '',
    gender: 'male',
    birth_date: '',
    birth_place: '',
  });

  // Orphan / Unconnected Person Linker
  const [linkingPerson, setLinkingPerson] = useState<Person | null>(null);
  const [linkTargetIds, setLinkTargetIds] = useState<string[]>([]);
  const [linkRelation, setLinkRelation] = useState<'parent_of' | 'child_of' | 'spouse_of'>('parent_of');

  // Package C: Duplicate Person Detection & Merge
  const [showDuplicatePanel, setShowDuplicatePanel] = useState(false);
  const [dupMergeBusy, setDupMergeBusy] = useState(false);
  const [manualPrimaryId, setManualPrimaryId] = useState('');
  const [manualDupId, setManualDupId] = useState('');
  const [alsoLinkSpouse, setAlsoLinkSpouse] = useState(true);
  const [adminInsertParentLast, setAdminInsertParentLast] = useState('');
  const [adminInsertParentFirst, setAdminInsertParentFirst] = useState('');
  const [adminInsertParentGender, setAdminInsertParentGender] = useState<'male' | 'female' | 'unknown'>('unknown');
  const [adminReparentTargetId, setAdminReparentTargetId] = useState('');
  const [adminTargetGeneration, setAdminTargetGeneration] = useState<number>(2);
  const [systemAudits, setSystemAudits] = useState<(AuditEntry & { actor_name?: string })[]>([]);

  // Temporary Archive (client-persisted soft hide until restored or trashed)
  const [tempArchivedIds, setTempArchivedIds] = useState<string[]>([]);
  const [archiveSubTab, setArchiveSubTab] = useState<'temp' | 'trash'>('temp');

  // Invite form & list
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'member'>('editor');
  const [inviteBusy, setInviteBusy] = useState(false);

  // 10s Undo Toast
  const [toast, setToast] = useState<{
    message: string;
    undo?: () => Promise<void>;
    secondsLeft: number;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string, undo?: () => Promise<void>) => {
    if (toastTimerRef.current) window.clearInterval(toastTimerRef.current);
    setToast({ message, undo, secondsLeft: 10 });
    toastTimerRef.current = window.setInterval(() => {
      setToast((prev) => {
        if (!prev) return null;
        if (prev.secondsLeft <= 1) {
          if (toastTimerRef.current) window.clearInterval(toastTimerRef.current);
          return null;
        }
        return { ...prev, secondsLeft: prev.secondsLeft - 1 };
      });
    }, 1000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearInterval(toastTimerRef.current);
    };
  }, []);

  // Verify Global Admin identity + load primary badge counts first, then hydrate secondary tabs without starving DB pool
  const refreshGlobalAdminData = useCallback(async (role: string) => {
    const [conns, onboardReqs] = await Promise.all([
      api<PendingRootConnection[]>('/admin/shared-lineage/connections?status=pending').catch(() => null),
      api<GuidedOnboardingRequest[]>('/admin/clan/onboarding/requests?status=pending')
        .then((rows) => {
          setOnboardingApiAvailable(true);
          return rows;
        })
        .catch((err) => {
          if (err instanceof ApiError && err.status === 404) setOnboardingApiAvailable(false);
          return null;
        }),
    ]);
    const loaded = Array.isArray(conns) && Array.isArray(onboardReqs);
    setRequestsReady(loaded);
    setPendingConnections(Array.isArray(conns) ? conns : []);
    setOnboardingRequests(Array.isArray(onboardReqs) ? onboardReqs : []);

    if (role !== 'SUPER_ADMIN') {
      setGlobalAdmins([]);
      setGlobalUsers([]);
      setGlobalFamilies([]);
      setSystemAudits([]);
      setMergeCandidates(null);
      return;
    }

    const [adminsList, usersList, famsList, sysAudits, donationInfo, mergeCand] = await Promise.all([
      api<GlobalAdminAccount[]>('/admin/admins').catch(() => []),
      api<GlobalUserRow[]>('/admin/users?limit=50').catch(() => []),
      api<GlobalFamilyRow[]>('/admin/families?limit=50').catch(() => []),
      api<(AuditEntry & { actor_name?: string })[]>('/admin/audit?limit=15').catch(() => []),
      api<{
        title?: string;
        purpose?: string;
        bank_name?: string;
        account_name?: string;
        account_number?: string;
        currency?: string;
        qr_image_url?: string | null;
        is_published?: boolean;
      } | null>('/admin/shared-lineage/donation-info').catch(() => null),
      api<MergeCandidatesData>('/admin/clan/onboarding/merge-candidates').catch(() => null),
    ]);
    setGlobalAdmins(Array.isArray(adminsList) ? adminsList : []);
    setGlobalUsers(Array.isArray(usersList) ? usersList : []);
    setGlobalFamilies(Array.isArray(famsList) ? famsList : []);
    setSystemAudits(Array.isArray(sysAudits) ? sysAudits : []);
    setMergeCandidates(mergeCand);
    if (mergeCand) {
      const firstSrc = mergeCand.source_families[0];
      setMergeSourceFamilyId((cur) => {
        const nextId = mergeCand.source_families.some((s) => s.id === cur) ? cur : firstSrc?.id || '';
        const pickedSrc = mergeCand.source_families.find((s) => s.id === nextId);
        setMergeSourcePersonId((pCur) =>
          pickedSrc?.persons.some((p) => p.id === pCur) ? pCur : pickedSrc?.persons[0]?.id || '',
        );
        return nextId;
      });
      setMergeTargetPersonId((cur) =>
        mergeCand.target_family?.persons.some((p) => p.id === cur)
          ? cur
          : mergeCand.target_family?.persons[0]?.id || '',
      );
    }
    if (donationInfo) {
      setDonationForm({
        title: donationInfo.title || '',
        purpose: donationInfo.purpose || '',
        bank_name: donationInfo.bank_name || '',
        account_name: donationInfo.account_name || '',
        account_number: donationInfo.account_number || '',
        currency: donationInfo.currency || 'MNT',
        qr_image_url: donationInfo.qr_image_url ?? null,
        is_published: Boolean(donationInfo.is_published),
      });
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      api<{ id: string; email?: string | null; role: string }>('/admin/me'),
      api<Family[]>('/families').catch(() => [] as Family[]),
    ])
      .then(([me, list]) => {
        if (!active) return;
        setAdminIdentity(me);
        setAdminGateChecked(true);
        setFamilies(list);
        const paramFam =
          typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search).get('family') ?? ''
            : '';
        const chosen = list.find((f) => f.id === paramFam)?.id ?? list[0]?.id ?? '';
        setFamilyId(chosen);
        if (!chosen) {
          setLoading(false);
          void refreshGlobalAdminData(me.role);
        }
      })
      .catch((cause) => {
        if (!active) return;
        if (cause instanceof ApiError && cause.status === 401) {
          router.replace('/login');
          return;
        }
        setGateError(!(cause instanceof ApiError && cause.status === 403));
        setAdminIdentity(null);
        setAdminGateChecked(true);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [router, refreshGlobalAdminData]);

  // Load temporary archive list from localStorage for this family
  useEffect(() => {
    if (!familyId) return;
    try {
      const raw = localStorage.getItem(TEMP_ARCHIVE_KEY_PREFIX + familyId);
      setTempArchivedIds(raw ? JSON.parse(raw) : []);
    } catch {
      setTempArchivedIds([]);
    }
  }, [familyId]);

  const persistTempArchive = useCallback(
    (next: string[]) => {
      setTempArchivedIds(next);
      if (!familyId) return;
      try {
        localStorage.setItem(TEMP_ARCHIVE_KEY_PREFIX + familyId, JSON.stringify(next));
      } catch {
        // ignore
      }
    },
    [familyId],
  );

  // Only apply the newest family response. Load Overview core data first for fast paint, then hydrate secondary tabs.
  const refreshFamilyData = useCallback(async (fid: string, adminRole?: string) => {
    if (!fid) return;
    const revision = ++loadRevision.current;
    setLoading(true);
    setError('');
    try {
      const [ppl, tr, mems, logs] = await Promise.all([
        api<Person[]>(`/families/${encodeURIComponent(fid)}/persons`).catch(() => null),
        api<TreeData>(`/families/${encodeURIComponent(fid)}/tree?depth=9`).catch(() => null),
        api<MemberRow[]>(`/families/${encodeURIComponent(fid)}/members`).catch(() => null),
        api<AuditEntry[]>(`/families/${encodeURIComponent(fid)}/audit`).catch(() => null),
      ]);
      if (revision !== loadRevision.current) return;
      setFamilyUnavailable(!ppl || !tr || !mems);
      setAuditUnavailable(!logs);
      setPeople(Array.isArray(ppl) ? ppl : []);
      setTree(tr);
      setMembers(Array.isArray(mems) ? mems : []);
      setAudits(Array.isArray(logs) ? logs : []);
      setLoading(false);

      const roleToLoad = adminRole ?? adminIdentity?.role;
      void Promise.all([
        api<TrashPageData>(`/families/${encodeURIComponent(fid)}/trash?page=1&page_size=25`).catch(() => ({ items: [], total: 0 })),
        api<InvitationRow[]>(`/families/${encodeURIComponent(fid)}/invitations`).catch(() => []),
        api<{ user_id: string; display_name: string; role: string; scopes: string[] }[]>(
          `/families/${encodeURIComponent(fid)}/admin-grants`,
        ).catch(() => []),
        roleToLoad ? refreshGlobalAdminData(roleToLoad) : Promise.resolve(),
      ]).then(([trshPage, invs, grants]) => {
        if (revision !== loadRevision.current) return;
        setTrashItems(Array.isArray(trshPage?.items) ? trshPage.items : []);
        setInvitations(Array.isArray(invs) ? invs : []);
        setAdminGrants(Array.isArray(grants) ? grants : []);
      });
    } catch {
      if (revision === loadRevision.current) {
        setFamilyUnavailable(true);
        setLoading(false);
      }
    }
  }, [adminIdentity?.role, refreshGlobalAdminData]);

  useEffect(() => {
    if (familyId) void refreshFamilyData(familyId, adminIdentity?.role);
  }, [familyId, adminIdentity?.role, refreshFamilyData]);

  const currentFamily = useMemo(
    () => families.find((f) => f.id === familyId) ?? null,
    [families, familyId],
  );

  // Compute connected vs orphan (unconnected) person IDs from real tree relationships
  const connectedIds = useMemo(() => {
    const set = new Set<string>();
    tree?.parent_child_relationships.forEach((r) => {
      set.add(r.parent_id);
      set.add(r.child_id);
    });
    tree?.marriages.forEach((m) => {
      set.add(m.person_1_id);
      set.add(m.person_2_id);
    });
    return set;
  }, [tree]);

  const activePeople = useMemo(
    () => people.filter((p) => !tempArchivedIds.includes(p.id)),
    [people, tempArchivedIds],
  );

  const orphanPeople = useMemo(
    () => activePeople.filter((p) => !connectedIds.has(p.id)),
    [activePeople, connectedIds],
  );

  const incompletePeople = useMemo(
    () => activePeople.filter((p) => completenessScore(p) < 80),
    [activePeople],
  );

  const duplicateCandidates = useMemo(
    () => findDuplicatePeople(activePeople),
    [activePeople],
  );

  const filteredPeople = useMemo(() => {
    const base =
      peopleFilter === 'unconnected'
        ? orphanPeople
        : peopleFilter === 'incomplete'
        ? incompletePeople
        : activePeople;
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter((p) => personName(p).toLowerCase().includes(q));
  }, [peopleFilter, orphanPeople, incompletePeople, activePeople, search]);

  const generationByPersonId = useMemo(() => {
    const map = new Map<string, number>();
    if (!tree) return map;
    const parentsByChild = new Map<string, string[]>();
    for (const edge of tree.parent_child_relationships) {
      const list = parentsByChild.get(edge.child_id) ?? [];
      list.push(edge.parent_id);
      parentsByChild.set(edge.child_id, list);
    }
    const visiting = new Set<string>();
    const compute = (id: string): number => {
      const cached = map.get(id);
      if (cached !== undefined) return cached;
      if (visiting.has(id)) return 1;
      visiting.add(id);
      const parents = parentsByChild.get(id) ?? [];
      const gen = parents.length === 0 ? 1 : 1 + Math.max(...parents.map(compute));
      visiting.delete(id);
      map.set(id, gen);
      return gen;
    };
    for (const person of tree.persons) {
      compute(person.id);
    }
    return map;
  }, [tree]);

  useEffect(() => {
    if (tab === 'people' && (editingPerson || linkingPerson)) {
      editorRef.current?.focus({ preventScroll: true });
      editorRef.current?.scrollIntoView({ block: 'start' });
    }
  }, [editingPerson, linkingPerson, tab]);

  function openEdit(p: Person) {
    setLinkingPerson(null);
    setEditingPerson(p);
    setPendingDiff(null);
    setEditForm({
      first_name: p.first_name || '',
      last_name: p.last_name || '',
      gender: p.gender || 'unknown',
      birth_date: p.birth_date || '',
      birth_place: p.birth_place || '',
      is_alive: p.is_alive,
      short_description: p.short_description || '',
    });
  }

  function prepareDiff(event: FormEvent) {
    event.preventDefault();
    if (!editingPerson) return;
    const changes: string[] = [];
    if (editForm.first_name !== editingPerson.first_name) changes.push(`Нэр: ${editingPerson.first_name} → ${editForm.first_name}`);
    if (editForm.gender !== editingPerson.gender) changes.push(`Хүйс: ${genderLabel(editingPerson.gender)} → ${genderLabel(editForm.gender)}`);
    if ((editForm.birth_date || '') !== (editingPerson.birth_date || '')) changes.push(`Төрсөн огноо шинэчлэгдэнэ`);
    if ((editForm.short_description || '') !== (editingPerson.short_description || '')) changes.push(`Намтар шинэчлэгдэнэ`);

    const prevPayload = {
      first_name: editingPerson.first_name,
      last_name: editingPerson.last_name,
      gender: editingPerson.gender,
      birth_date: editingPerson.birth_date || null,
      birth_place: editingPerson.birth_place || null,
      is_alive: editingPerson.is_alive,
      short_description: editingPerson.short_description || null,
    };
    const nextPayload = {
      first_name: editForm.first_name.trim(),
      last_name: editForm.last_name.trim(),
      gender: editForm.gender,
      birth_date: editForm.birth_date || null,
      birth_place: editForm.birth_place.trim() || null,
      is_alive: editForm.is_alive,
      short_description: editForm.short_description.trim() || null,
    };
    setPendingDiff({
      personId: editingPerson.id,
      personLabel: personName(editingPerson),
      summary: changes.length ? changes.join(' · ') : 'Мэдээлэл шинэчлэгдэнэ',
      prevPayload,
      nextPayload,
    });
  }

  async function commitDiff() {
    if (!pendingDiff || !familyId) return;
    const diff = pendingDiff;
    const birthCheck = normalizeFlexibleDate(String(diff.nextPayload.birth_date || ''));
    if (birthCheck.error) {
      setError(birthCheck.error);
      return;
    }
    const cleanNext = { ...diff.nextPayload, birth_date: birthCheck.iso };
    setSaving(true);
    setError('');
    try {
      const personUrl = `/families/${encodeURIComponent(familyId)}/persons/${encodeURIComponent(diff.personId)}`;
      await api(personUrl, {
        method: 'PATCH',
        body: JSON.stringify(cleanNext),
      });
      setPendingDiff(null);
      setEditingPerson(null);
      await refreshFamilyData(familyId);
      showToast(`${diff.personLabel}-ийн мэдээлэл хадгалагдлаа`, async () => {
        await api(personUrl, {
          method: 'PATCH',
          body: JSON.stringify(diff.prevPayload),
        });
        await refreshFamilyData(familyId);
      });
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Хүний мэдээллийг хадгалж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDirectPhotoUpload(person: Person, file: File, updated: number) {
    if (!familyId) return;
    setSaving(true);
    try {
      const prepared = await preparePortraitUpload(file);
      const endpoint = `/families/${encodeURIComponent(familyId)}/persons/${encodeURIComponent(person.id)}/profile-photo`;
      const result = await api<{ profile_photo_url?: string }>(endpoint, {
        method: 'POST',
        body: prepared,
        headers: {
          'Content-Type': prepared.type,
          'X-File-Name': encodeURIComponent(prepared.name),
        },
      });
      announcePhotoChange({
        endpoint,
        hasPhoto: true,
        url: result?.profile_photo_url || `${endpoint}?v=${updated}`,
      });
      await refreshFamilyData(familyId);
      showToast(`${personName(person)}-ийн зураг шинэчлэгдлээ`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Зураг оруулахад алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  async function handleAddPerson(event: FormEvent) {
    event.preventDefault();
    if (!familyId || !newPersonForm.first_name.trim()) return;
    const parsedBirth = normalizeFlexibleDate(newPersonForm.birth_date);
    if (parsedBirth.error) {
      setError(parsedBirth.error);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api(`/families/${encodeURIComponent(familyId)}/persons`, {
        method: 'POST',
        body: JSON.stringify({
          first_name: newPersonForm.first_name.trim(),
          last_name: newPersonForm.last_name.trim(),
          gender: newPersonForm.gender,
          birth_date: parsedBirth.iso,
          birth_place: newPersonForm.birth_place.trim() || null,
          is_alive: true,
          visibility: 'family',
        }),
      });
      setShowAddPerson(false);
      setNewPersonForm({ first_name: '', last_name: '', gender: 'male', birth_date: '', birth_place: '' });
      await refreshFamilyData(familyId);
      showToast('Шинэ хүн амжилттай бүртгэгдлээ');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Хүн нэмэхэд алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  function toggleLinkTarget(pid: string) {
    setLinkTargetIds((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid],
    );
  }

  async function handleLinkOrphan(event: FormEvent) {
    event.preventDefault();
    if (!familyId || !linkingPerson || linkTargetIds.length === 0) return;
    setSaving(true);
    setError('');
    try {
      const spouseIds = (tree?.marriages ?? [])
        .filter((m) => m.person_1_id === linkingPerson.id || m.person_2_id === linkingPerson.id)
        .map((m) => (m.person_1_id === linkingPerson.id ? m.person_2_id : m.person_1_id));
      let createdCount = 0;

      for (const targetId of linkTargetIds) {
        if (linkRelation === 'spouse_of') {
          await api(`/families/${encodeURIComponent(familyId)}/marriages`, {
            method: 'POST',
            body: JSON.stringify({
              person_1_id: linkingPerson.id,
              person_2_id: targetId,
              status: 'married',
            }),
          });
          createdCount += 1;
        } else {
          const parent_id = linkRelation === 'parent_of' ? linkingPerson.id : targetId;
          const child_id = linkRelation === 'parent_of' ? targetId : linkingPerson.id;
          await api(`/families/${encodeURIComponent(familyId)}/relationships/parent-child`, {
            method: 'POST',
            body: JSON.stringify({ parent_id, child_id, relationship_type: 'biological' }),
          });
          createdCount += 1;
          if (linkRelation === 'parent_of' && alsoLinkSpouse && spouseIds.length > 0) {
            for (const spId of spouseIds) {
              if (spId === targetId) continue;
              try {
                await api(`/families/${encodeURIComponent(familyId)}/relationships/parent-child`, {
                  method: 'POST',
                  body: JSON.stringify({ parent_id: spId, child_id: targetId, relationship_type: 'biological' }),
                });
              } catch {
                // Ignore duplicate edge if already linked to spouse
              }
            }
          }
        }
      }

      const linkedName = personName(linkingPerson);
      setLinkTargetIds([]);
      await refreshFamilyData(familyId);
      showToast(`${linkedName} — ${createdCount} холбоос амжилттай үүслээ`);
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Модонд холбоход алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveParentChild(edgeId: string) {
    if (!familyId || saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/families/${encodeURIComponent(familyId)}/relationships/parent-child/${encodeURIComponent(edgeId)}`, {
        method: 'DELETE',
      });
      await refreshFamilyData(familyId);
      showToast('Эцэг/эх-хүүхдийн холбоог салгалаа');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Холбоог салгаж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveMarriage(marriageId: string) {
    if (!familyId || saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/families/${encodeURIComponent(familyId)}/marriages/${encodeURIComponent(marriageId)}`, {
        method: 'DELETE',
      });
      await refreshFamilyData(familyId);
      showToast('Гэрлэлтийн холбоог салгалаа');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Гэрлэлтийг салгаж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSetRootPerson(personId: string) {
    if (!familyId || !personId || saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/families/${encodeURIComponent(familyId)}/root`, {
        method: 'PUT',
        body: JSON.stringify({ person_id: personId }),
      });
      await refreshFamilyData(familyId);
      showToast('1-р үеийн үндсэн эх хүн шинэчлэгдлээ');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Үндсэн эх хүнийг тохируулж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  function tempArchivePerson(p: Person) {
    const next = Array.from(new Set([...tempArchivedIds, p.id]));
    persistTempArchive(next);
    showToast(`${personName(p)} түр архив руу шилжлээ`, async () => {
      persistTempArchive(next.filter((id) => id !== p.id));
    });
  }

  function restoreTempArchive(personId: string) {
    persistTempArchive(tempArchivedIds.filter((id) => id !== personId));
    showToast('Түр архиваас буцааж гаргалаа');
  }

  async function handleDeletePerson(p: Person) {
    if (!familyId || saving) return;
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`"${personName(p)}" хүнийг устгаж хогийн сав руу шилжүүлэх үү? (Холбоосууд нь салж, хогийн саваас сэргээх боломжтой хэвээр үлдэнэ)`)
    ) {
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api(`/families/${encodeURIComponent(familyId)}/persons/${encodeURIComponent(p.id)}?force=true`, {
        method: 'DELETE',
      });
      if (linkingPerson?.id === p.id) setLinkingPerson(null);
      if (editingPerson?.id === p.id) setEditingPerson(null);
      await refreshFamilyData(familyId);
      showToast(`${personName(p)} хогийн сав руу шилжлээ`);
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Хүнийг устгаж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateMemberRole(targetUserId: string, nextRole: 'editor' | 'member') {
    if (!familyId || saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/families/${encodeURIComponent(familyId)}/members/${encodeURIComponent(targetUserId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      await refreshFamilyData(familyId);
      showToast('Гишүүний эрх шинэчлэгдлээ');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Гишүүний эрхийг өөрчилж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRevokeInvitation(invitationId: string) {
    if (!familyId || saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/families/${encodeURIComponent(familyId)}/invitations/${encodeURIComponent(invitationId)}`, {
        method: 'DELETE',
      });
      setInvitations((prev) => prev.filter((item) => item.id !== invitationId));
      showToast('Урилгыг цуцаллаа');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Урилгыг цуцалж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  function handleToggleGrantScope(userId: string, scope: string) {
    setAdminGrants((current) =>
      current.map((member) =>
        member.user_id !== userId
          ? member
          : {
              ...member,
              scopes: member.scopes.includes(scope)
                ? member.scopes.filter((item) => item !== scope)
                : [...member.scopes, scope],
            },
      ),
    );
  }

  async function handleSaveMemberGrants(userId: string, scopes: string[]) {
    if (!familyId || grantSavingUserId) return;
    setGrantSavingUserId(userId);
    setError('');
    try {
      await api<void>(`/families/${encodeURIComponent(familyId)}/admin-grants/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        body: JSON.stringify({ scopes }),
      });
      showToast('Нарийвчилсан эрх хадгалагдлаа');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Эрхийг хадгалж чадсангүй.');
    } finally {
      setGrantSavingUserId('');
    }
  }

  async function handleChangeGlobalAdminRole(userId: string, nextRole: 'ADMIN' | 'MODERATOR') {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/admin/admins/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        body: JSON.stringify({ role: nextRole }),
      });
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      showToast('Админы түвшинг шинэчиллээ');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Админы түвшинг өөрчилж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function sendInvitation(event: FormEvent) {
    event.preventDefault();
    if (!familyId || inviteBusy || !inviteEmail.trim()) return;
    setInviteBusy(true);
    setError('');
    try {
      await api(`/families/${encodeURIComponent(familyId)}/invitations`, {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      });
      setInviteEmail('');
      await refreshFamilyData(familyId);
      showToast('Урилга амжилттай илгээгдлээ');
    } catch {
      setError('Урилга илгээж чадсангүй. Имэйл хаягаа шалгана уу.');
    } finally {
      setInviteBusy(false);
    }
  }

  async function restoreTrashItem(item: TrashItem) {
    if (!familyId) return;
    setSaving(true);
    try {
      await api(`/families/${encodeURIComponent(familyId)}/trash/${encodeURIComponent(item.id)}/restore`, {
        method: 'POST',
      });
      await refreshFamilyData(familyId);
      showToast(`${item.last_name} ${item.first_name} хогийн савнаас сэргээгдлээ`);
    } catch {
      setError('Хогийн савнаас сэргээж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDecideRootConnection(targetFamilyId: string, approve: boolean) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/admin/shared-lineage/connections/${encodeURIComponent(targetFamilyId)}/decision`, {
        method: 'POST',
        body: JSON.stringify({ approve }),
      });
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      showToast(approve ? 'Гэр бүлийн салбарыг Эх модонд баталж холболоо!' : 'Холбогдох хүсэлтийг татгалзлаа');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Хүсэлтийг шийдвэрлэж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleGrantGlobalAdmin(event: FormEvent) {
    event.preventDefault();
    if (!grantUserId || saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/admin/admins/${encodeURIComponent(grantUserId)}`, {
        method: 'PUT',
        body: JSON.stringify({ role: grantRole }),
      });
      setGrantUserId('');
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      showToast('Системийн Админ эрх амжилттай олголоо');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Админ эрх олгож чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRevokeGlobalAdmin(userId: string) {
    if (saving) return;
    if (typeof window !== 'undefined' && !window.confirm('Энэ хэрэглэгчийн системийн Админ эрхийг цуцлах уу?')) return;
    setSaving(true);
    setError('');
    try {
      await api(`/admin/admins/${encodeURIComponent(userId)}`, { method: 'DELETE' });
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      showToast('Админ эрхийг цуцаллаа');
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.validationMessage || cause.message) : 'Админ эрхийг цуцалж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleApproveOnboarding(reqId: string) {
    setSaving(true);
    setError('');
    try {
      const res = await api<{ created_accounts?: string[]; created_relatives?: number }>(
        `/admin/clan/onboarding/requests/${reqId}/approve`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      if (familyId) await refreshFamilyData(familyId);
      const accs = Array.isArray(res.created_accounts) ? res.created_accounts : [];
      showToast(
        accs.length > 0
          ? `Батлагдлаа! Автомат аккаунт үүссэн: ${accs.join(', ')}`
          : 'Гишүүний хүсэлт батлагдаж, удмын модонд холбогдлоо.',
      );
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Батлахад алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRejectOnboarding(reqId: string, banUser: boolean) {
    if (banUser && !window.confirm('Энэ аккаунтыг ХААЖ (Ban) дахин нэвтрэх боломжгүй болгох уу?')) return;
    setSaving(true);
    setError('');
    try {
      await api(`/admin/clan/onboarding/requests/${reqId}/reject`, {
        method: 'POST',
        body: JSON.stringify({
          ban_user: banUser,
          review_note: banUser ? 'Хуурамч эсвэл гадны аккаунт тул хаагдлаа.' : 'Мэдээллээ нягтлаад дахин илгээнэ үү.',
        }),
      });
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      showToast(banUser ? 'Хүсэлт цуцлагдаж, аккаунт ХААГДЛАА (Ban).' : 'Хүсэлтээс татгалзлаа.');
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Үйлдэл амжилтгүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleUserBan(userId: string, currentlyActive: boolean) {
    const nextActive = !currentlyActive;
    if (!nextActive && !window.confirm('Энэ аккаунтыг хаах (Ban) уу?')) return;
    setSaving(true);
    setError('');
    try {
      await api(`/admin/users/${userId}/status`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: nextActive }),
      });
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      showToast(nextActive ? 'Аккаунтыг сэргээлээ.' : 'Аккаунтыг хаалаа (Ban).');
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Төлөв солиход алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteUserAccount(userId: string, label: string) {
    if (!window.confirm(`"${label}" аккаунтыг бүрмөсөн устгах уу? Устгасны дараа энэ имэйлээр шинээр бүртгүүлэх боломжтой болно.`)) return;
    setSaving(true);
    setError('');
    try {
      await api(`/admin/users/${userId}`, { method: 'DELETE' });
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      showToast(`"${label}" аккаунт устгагдлаа.`);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Аккаунт устгахад алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteTestFamily(famId: string, famName: string) {
    if (!window.confirm(`"${famName}" гэр бүлийн орчинг устгах (архивлах) уу?`)) return;
    setSaving(true);
    setError('');
    try {
      await api(`/admin/families/${famId}`, { method: 'DELETE' });
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      const list = await api<Family[]>('/families').catch(() => []);
      setFamilies(list);
      if (familyId === famId) setFamilyId(list[0]?.id ?? '');
      showToast(`"${famName}" гэр бүл устгагдлаа.`);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Гэр бүл устгахад алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveDonationInfo(e: FormEvent) {
    e.preventDefault();
    if (donationSaving) return;
    setDonationSaving(true);
    setError('');
    try {
      const saved = await api<{
        title: string;
        purpose: string;
        bank_name: string;
        account_name: string;
        account_number: string;
        currency: string;
        qr_image_url: string | null;
        is_published: boolean;
      }>('/admin/shared-lineage/donation-info', {
        method: 'PUT',
        body: JSON.stringify({
          title: donationForm.title.trim(),
          purpose: donationForm.purpose.trim(),
          bank_name: donationForm.bank_name.trim(),
          account_name: donationForm.account_name.trim(),
          account_number: donationForm.account_number.trim(),
          currency: (donationForm.currency || 'MNT').trim().toUpperCase().slice(0, 3),
          qr_image_url: donationForm.qr_image_url?.trim() || null,
          is_published: Boolean(donationForm.is_published),
        }),
      });
      setDonationForm({
        title: saved.title || '',
        purpose: saved.purpose || '',
        bank_name: saved.bank_name || '',
        account_name: saved.account_name || '',
        account_number: saved.account_number || '',
        currency: saved.currency || 'MNT',
        qr_image_url: saved.qr_image_url ?? null,
        is_published: Boolean(saved.is_published),
      });
      showToast(
        saved.is_published
          ? 'Хандивын дансны мэдээлэл хадгалагдаж, дээд буланд нийтлэгдлээ.'
          : 'Хандивын данс хадгалагдаж, дээд булангаас нуугдлаа.',
      );
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Дансны мэдээлэл хадгалахад алдаа гарлаа.');
    } finally {
      setDonationSaving(false);
    }
  }

  async function handleSendPasswordRecovery(userId: string, email: string) {
    if (!window.confirm(`${email} хаяг руу нууц үг сэргээх холбоос илгээх үү?`)) return;
    setSaving(true);
    setError('');
    try {
      await api(`/admin/users/${userId}/recovery`, { method: 'POST' });
      showToast(`${email} руу нууц үг сэргээх холбоос илгээлээ.`);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Нууц үг сэргээх холбоос илгээхэд алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  async function handleMergeFamily(e: FormEvent) {
    e.preventDefault();
    if (mergeBusy || !mergeCandidates?.target_family || !mergeSourceFamilyId || !mergeSourcePersonId || !mergeTargetPersonId) {
      return;
    }
    if (mergeMode === 'bridge_parent' && !bridgeFirstName.trim()) {
      setError('Дунд үеийн эцэг/эхийн нэрийг оруулна уу.');
      return;
    }
    const srcFam = mergeCandidates.source_families.find((f) => f.id === mergeSourceFamilyId);
    const tgtFam = mergeCandidates.target_family;
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        `"${srcFam?.name || 'Эх гэр бүл'}" (${srcFam?.person_count ?? 0} хүн)-ийг "${tgtFam.name}" үндсэн удмын модонд нэгтгэж, хуучин гэр бүлийн орчинг хаах уу?`,
      )
    ) {
      return;
    }
    setMergeBusy(true);
    setError('');
    try {
      const res = await api<{
        moved_persons: number;
        moved_members: number;
        created_accounts: string[];
        total_clan_persons: number;
      }>('/admin/clan/onboarding/merge-family', {
        method: 'POST',
        body: JSON.stringify({
          source_family_id: mergeSourceFamilyId,
          target_family_id: tgtFam.id,
          source_person_id: mergeSourcePersonId,
          target_person_id: mergeTargetPersonId,
          mode: mergeMode,
          ...(mergeMode === 'bridge_parent'
            ? {
                bridge_parent: {
                  relation: 'parent',
                  last_name: bridgeLastName.trim(),
                  first_name: bridgeFirstName.trim(),
                  gender: bridgeGender,
                  email: bridgeEmail.trim() || null,
                },
              }
            : {}),
        }),
      });
      setBridgeLastName('');
      setBridgeFirstName('');
      setBridgeEmail('');
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      const list = await api<Family[]>('/families').catch(() => []);
      setFamilies(list);
      const nextFid = list.some((f) => f.id === tgtFam.id) ? tgtFam.id : list[0]?.id ?? '';
      if (nextFid) {
        setFamilyId(nextFid);
        await refreshFamilyData(nextFid);
      }
      const extraAcc = res.created_accounts?.length ? ` · Шинэ аккаунт: ${res.created_accounts.join(', ')}` : '';
      showToast(
        `Амжилттай нэгтгэлээ! +${res.moved_persons} хүн, +${res.moved_members} аккаунт (Нийт мод: ${res.total_clan_persons} хүн)${extraAcc}`,
      );
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Гэр бүл нэгтгэхэд алдаа гарлаа.');
    } finally {
      setMergeBusy(false);
    }
  }

  async function handleMergeDuplicatePersons(primaryId: string, duplicateId: string) {
    if (!familyId || !primaryId || !duplicateId || dupMergeBusy) return;
    if (primaryId === duplicateId) {
      setError('Ижил хүнийг өөртэй нь нэгтгэх боломжгүй.');
      return;
    }
    const primaryObj = people.find((p) => p.id === primaryId);
    const dupObj = people.find((p) => p.id === duplicateId);
    const ok = window.confirm(
      `«${dupObj ? personName(dupObj) : 'Давхардал'}»-ийн бүх холбоос, гэрлэлт, намтар, дурсамжийг «${primaryObj ? personName(primaryObj) : 'Үндсэн хүн'}» рүү шилжүүлж давхардлыг устгах уу?`,
    );
    if (!ok) return;
    setDupMergeBusy(true);
    setError('');
    try {
      const res = await api<{
        merged: boolean;
        moved_relationships: number;
        moved_marriages: number;
        moved_events: number;
        moved_tags: number;
      }>(`/admin/families/${encodeURIComponent(familyId)}/persons/merge`, {
        method: 'POST',
        body: JSON.stringify({
          primary_person_id: primaryId,
          duplicate_person_id: duplicateId,
        }),
      });
      setManualPrimaryId('');
      setManualDupId('');
      await refreshFamilyData(familyId);
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      showToast(
        `Давхардсан хүн амжилттай нэгтгэгдлээ! (${res.moved_relationships} холбоос, ${res.moved_marriages} гэрлэлт, ${res.moved_events} үйл явдал шилжлээ)`,
      );
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Давхардсан хүн нэгтгэхэд алдаа гарлаа.');
    } finally {
      setDupMergeBusy(false);
    }
  }

  async function handleBootstrapClanRoot() {
    setSaving(true);
    setError('');
    try {
      const res = await api<{ clan_family_id: string; created: boolean }>(
        '/admin/clan/onboarding/bootstrap-root',
        { method: 'POST' },
      );
      const list = await api<Family[]>('/families').catch(() => []);
      setFamilies(list);
      const nextFid = list.find((f) => f.id === res.clan_family_id)?.id ?? list[0]?.id ?? '';
      if (nextFid) {
        setFamilyId(nextFid);
        await refreshFamilyData(nextFid);
      }
      if (adminIdentity) await refreshGlobalAdminData(adminIdentity.role);
      showToast('ГУУЛИНГИЙНХАН үндсэн удмын мод (Ядамсүрэн ⚭ Гүнд + 4 салбар) амжилттай үүслээ!');
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.validationMessage || cause.message
          : 'Үндсэн удмын мод эхлүүлж чадсангүй.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleAdminInsertIntermediateParent() {
    if (!familyId || !linkingPerson || saving) return;
    setSaving(true);
    setError('');
    const firstName = adminInsertParentFirst.trim() || 'Тодорхойгүй';
    try {
      await api(`/families/${encodeURIComponent(familyId)}/persons/${encodeURIComponent(linkingPerson.id)}/parent`, {
        method: 'PUT',
        body: JSON.stringify({
          insert_parent_first_name: firstName,
          insert_parent_last_name: adminInsertParentLast.trim(),
          insert_parent_gender: adminInsertParentGender,
        }),
      });
      setAdminInsertParentFirst('');
      setAdminInsertParentLast('');
      await refreshFamilyData(familyId);
      showToast(`${personName(linkingPerson)} болон үр удам нь +1 үе доош шилжлээ!`);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Үе шилжүүлэхэд алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  async function handleAdminSetGeneration() {
    if (!familyId || !linkingPerson || saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await api<{ generation?: number; inserted_count?: number; cleaned_placeholders?: number }>(
        `/families/${encodeURIComponent(familyId)}/persons/${encodeURIComponent(linkingPerson.id)}/parent`,
        {
          method: 'PUT',
          body: JSON.stringify({ target_generation: adminTargetGeneration }),
        },
      );
      await refreshFamilyData(familyId);
      const targetGen = res?.generation ?? adminTargetGeneration;
      showToast(`${personName(linkingPerson)} → ${targetGen}-р үе болж шинэчлэгдлээ!`);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Үе өөрчилж чадсангүй.');
    } finally {
      setSaving(false);
    }
  }

  async function handleAdminReparentPerson() {
    if (!familyId || !linkingPerson || !adminReparentTargetId || saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/families/${encodeURIComponent(familyId)}/persons/${encodeURIComponent(linkingPerson.id)}/parent`, {
        method: 'PUT',
        body: JSON.stringify({ parent_id: adminReparentTargetId }),
      });
      setAdminReparentTargetId('');
      await refreshFamilyData(familyId);
      showToast(`${personName(linkingPerson)}-ийн эцэг/эх болон үе шинэчлэгдлээ!`);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.validationMessage || cause.message : 'Эцэг/эх шилжүүлэхэд алдаа гарлаа.');
    } finally {
      setSaving(false);
    }
  }

  if (!adminGateChecked || (loading && !families.length)) {
    return (
      <div className="adv3-content">
        <div className="hush-empty">Удирдлагын төвийг ачаалж байна…</div>
      </div>
    );
  }

  if (gateError) {
    return <div className="adv3-content" role="alert">
      <p>Админы мэдээллийг ачаалж чадсангүй.</p>
      <button className="adv3-btn" onClick={() => window.location.reload()}>Дахин ачаалах</button>
    </div>;
  }

  if (!adminIdentity) return <FamilyAdminGate />;

  if (!families.length) {
    return (
      <div className="adv3-content">
        <div className="hush-empty">
          {adminIdentity.role === 'SUPER_ADMIN' ? (
            <>
              <h2>Үндсэн удмын мод эхлүүлэх</h2>
              <p>
                Энэ орчинд үндсэн <strong>ГУУЛИНГИЙНХАН</strong> гэр бүлийн мод (Ядамсүрэн ⚭ Гүнд болон 4 салбар: Баавай, Бадамдорж, Долгор, Нансалмаа) хараахан үүсээгүй байна.
              </p>
              {error && (
                <div role="alert" style={{ marginTop: 10, padding: '10px 14px', borderRadius: 10, background: 'var(--ui-danger-soft, var(--err-bg))', color: 'var(--ui-danger, var(--err))', fontSize: 13 }}>
                  {error}
                </div>
              )}
              <div style={{ marginTop: 14, display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="adv3-btn is-primary"
                  disabled={saving}
                  onClick={() => void handleBootstrapClanRoot()}
                >
                  {saving ? 'Үүсгэж байна…' : 'ГУУЛИНГИЙНХАН (4 салбар) үүсгэх'}
                </button>
                <Link href="/tree" className="adv3-btn">
                  ← Удмын мод руу буцах
                </Link>
              </div>
            </>
          ) : (
            <>
              <h2>Удирдлагын эрх олдсонгүй</h2>
              <p>Та Эзэмшигч (Owner) эсвэл Засагч (Editor) эрхтэй гэр бүлтэй байх шаардлагатай.</p>
              <Link href="/tree" className="adv3-btn is-primary" style={{ marginTop: 12 }}>
                ← Удмын мод руу буцах
              </Link>
            </>
          )}
        </div>
      </div>
    );
  }

  const personMap = new Map(linkingPerson ? people.map((x) => [x.id, x] as const) : []);
  const parentEdges = linkingPerson ? (tree?.parent_child_relationships ?? []).filter(e => e.child_id === linkingPerson.id) : [];
  const childEdges = linkingPerson ? (tree?.parent_child_relationships ?? []).filter(e => e.parent_id === linkingPerson.id) : [];
  const marriageEdges = linkingPerson ? (tree?.marriages ?? []).filter(
    (m) => m.person_1_id === linkingPerson.id || m.person_2_id === linkingPerson.id,
  ) : [];
  const spouseNames = marriageEdges
    .map((m) => personMap.get(m.person_1_id === linkingPerson?.id ? m.person_2_id : m.person_1_id))
    .filter(Boolean)
    .map((sp) => personName(sp!));

  const archivedPeople = people.filter((p) => tempArchivedIds.includes(p.id));

  const pendingCount = requestsReady ? pendingConnections.length + onboardingRequests.length : null;
  const available = !loading && !familyUnavailable;
  const connected = activePeople.length - orphanPeople.length;
  const progress = activePeople.length ? Math.round(connected * 100 / activePeople.length) : 0;
  const navigation: [AdminTab, string, typeof LayoutDashboard, number?][] = [
    ['overview', 'Тойм', LayoutDashboard],
    ['ancestry', 'Холбох хүсэлт', Inbox, pendingCount ?? undefined],
    ['people', 'Хүмүүс ба холбоос', Network],
    ['members', 'Гишүүд ба урилга', Users],
    ['content', 'Данс ба мэдэгдэл', FileText],
    ['settings', 'Эрх ба тохиргоо', Settings2],
    ['archive', 'Архив ба хогийн сав', Archive],
  ];

  function navigate(next: AdminTab) {
    setTab(next);
    window.scrollTo(0, 0);
  }

  function showPeople(filter: PeopleFilter, add = false) {
    setSearch('');
    setPeopleFilter(filter);
    setShowAddPerson(add);
    setEditingPerson(null);
    setLinkingPerson(null);
    setShowDuplicatePanel(false);
    navigate('people');
  }

  const metrics = [
    { label: 'Удмын хүн', count: available ? activePeople.length : null, icon: Network, open: () => showPeople('all') },
    { label: 'Гишүүн', count: available ? members.length : null, icon: Users, open: () => navigate('members') },
    { label: 'Хүлээгдэж буй хүсэлт', count: pendingCount, icon: Inbox, open: () => navigate('ancestry') },
    { label: 'Түр архив', count: loading ? null : archivedPeople.length, icon: Archive, open: () => navigate('archive') },
  ];

  return (
    <div className="adv3-shell">
      <aside className="adv3-sidebar" aria-label="Админ удирдлагын цэс">
        <Link className="adv3-brand" href={`/dashboard?family=${encodeURIComponent(familyId)}`}>
          <TreeDeciduous size={32} />
          <span>Гуулингийнхан<small>Удирдлагын төв</small></span>
        </Link>
        <select className="adv3-mobile-nav" value={tab} aria-label="Удирдлагын хэсэг"
          onChange={event => navigate(event.target.value as AdminTab)}>
          {navigation.map(([id, label, , count]) => (
            <option key={id} value={id}>{label}{count ? ` (${count})` : ''}</option>
          ))}
        </select>
        {navigation.map(([id, label, Icon, count]) => (
          <button
            key={id}
            type="button"
            className={`adv3-nav-btn ${tab === id ? 'is-active' : ''}`}
            aria-current={tab === id ? 'page' : undefined}
            onClick={() => navigate(id)}
          >
            <span className="adv3-nav-btn__left">
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
            </span>
            {count !== undefined && count > 0 && <span className="adv3-nav-badge">{count}</span>}
          </button>
        ))}

        <div className="adv3-sidebar-footer">
          <Link href={`/dashboard?family=${encodeURIComponent(familyId)}`} className="adv3-nav-btn">
            <span className="adv3-nav-btn__left"><LayoutDashboard size={16} /> Гэр бүлийн самбар</span>
          </Link>
          <Link
            href={familyId ? `/tree?family=${encodeURIComponent(familyId)}` : '/tree'}
            className="adv3-nav-btn"
            style={{ textDecoration: 'none' }}
          >
            <span className="adv3-nav-btn__left">
              <ArrowLeft size={16} />
              <span>Удмын мод руу</span>
            </span>
          </Link>
        </div>
      </aside>

      <div className="adv3-main">
        <header className="adv3-topbar">
          {families.length > 1 ? (
            <select
              className="adv3-family-select"
              value={familyId}
              disabled={loading || saving}
              onChange={(event) => {
                const url = new URL(window.location.href);
                url.searchParams.set('family', event.target.value);
                window.location.assign(url.href);
              }}
              aria-label="Гэр бүл сонгох"
            >
              {families.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="adv3-family-pill">
              <TreeDeciduous size={18} /> {currentFamily?.name}
            </span>
          )}

          <div className="adv3-topbar-right">
            <span className="adv3-role"><ShieldCheck size={16} />
              {adminIdentity.role === 'SUPER_ADMIN' ? 'Ерөнхий админ' : adminIdentity.role === 'ADMIN' ? 'Админ' : 'Хянагч'}
            </span>
            <ThemePicker variant="compact" />
            <Link
              href={familyId ? `/tree?family=${encodeURIComponent(familyId)}` : '/tree'}
              className="adv3-btn"
            >
              <ArrowLeft size={14} /> Удмын мод
            </Link>
          </div>
        </header>

        <div className="adv3-content">
          {error && (
            <div className="settings-v2-notice is-error" role="alert">
              <span>{error}</span>
            </div>
          )}

          {/* TAB 1: OVERVIEW (Тойм) */}
          {tab === 'overview' && (
            <>
              <div className="adv3-banner">
                <h1>Удмын сангийн тойм</h1>
                <div className="adv3-actions">
                  <button type="button" onClick={() => showPeople('all', true)}>
                    <Plus size={18} /> Хүн нэмэх
                  </button>
                  <button type="button" onClick={() => navigate('members')}>
                    <UserPlus size={17} /> Гишүүн урих
                  </button>
                </div>
              </div>

              <section className="adv3-metrics" aria-label="Системийн бүртгэл" aria-busy={loading}>
                {metrics.map(({ label, count, icon: Icon, open }) => (
                  <button key={label} onClick={open}>
                    <Icon size={21} />
                    <span>{label}</span>
                    <strong>{count ?? '—'}</strong>
                    <ArrowUpRight size={16} />
                  </button>
                ))}
              </section>
              {(familyUnavailable || auditUnavailable || requestsReady === false) && (
                <div className="adv3-warning" role="alert">
                  Зарим мэдээллийг ачаалж чадсангүй.
                  <button className="adv3-btn" onClick={() => window.location.reload()}>Дахин ачаалах</button>
                </div>
              )}

              <div className="adv3-two-col adv3-overview">
                <section className="adv3-card">
                  <h2>Ургийн модны холбоос</h2>
                  <div className="adv3-progress">
                    <strong>{available && activePeople.length ? progress + '%' : '—'}</strong>
                    <span>{available ? `${activePeople.length} хүнээс ${connected} нь холбоостой` : 'Мэдээлэл хүлээгдэж байна'}</span>
                    <progress max="100" value={available ? progress : 0} aria-label="Холбоостой хүмүүсийн хувь" />
                  </div>
                  <button className="adv3-task" onClick={() => showPeople('unconnected')}>
                    <Link2 size={18} /> Холбоосгүй хүн <b>{available ? orphanPeople.length : '—'}</b><ChevronRight size={16} />
                  </button>
                  <button className="adv3-task" onClick={() => showPeople('incomplete')}>
                    <CircleUserRound size={18} /> Мэдээлэл дутуу хүн <b>{available ? incompletePeople.length : '—'}</b><ChevronRight size={16} />
                  </button>
                  <button className="adv3-task" onClick={() => navigate('ancestry')}>
                    <Inbox size={18} /> Холбох хүсэлт <b>{pendingCount ?? '—'}</b><ChevronRight size={16} />
                  </button>
                </section>

                <section className="adv3-card">
                  <h2><History size={19} /> Сүүлийн үйлдлүүд</h2>
                  {loading || auditUnavailable || !audits.length ? (
                    <p className="adv3-sub">{loading ? 'Ачаалж байна…' : auditUnavailable ? 'Түүхийг ачаалж чадсангүй.' : 'Сүүлийн үйлдэл бүртгэгдээгүй байна.'}</p>
                  ) : (
                    audits.slice(0, expandedAudit ? audits.length : 4).map(log => (
                      <div className="adv3-event" key={log.id}>
                        <div>
                          <strong>{auditActionLabel(log.action)}</strong>
                          <time dateTime={log.created_at}>{new Date(log.created_at).toLocaleString('mn-MN', { dateStyle: 'medium', timeStyle: 'short' })}</time>
                        </div>
                        <span className="adv3-tag">{auditTargetLabel(log.target_type)}</span>
                      </div>
                    ))
                  )}
                  {audits.length > 4 && (
                    <button className="adv3-more" aria-expanded={expandedAudit} onClick={() => setExpandedAudit(!expandedAudit)}>
                      {expandedAudit ? 'Хураах' : `Бүгдийг харах (${audits.length})`}
                    </button>
                  )}
                </section>
              </div>

              {adminIdentity.role === 'SUPER_ADMIN' && systemAudits.length > 0 && (
                <section className="adv3-card" style={{ marginTop: 16 }}>
                  <h3>Системийн үйлдлийн түүх ({systemAudits.length})</h3>
                  <div style={{ maxHeight: 280, overflowY: 'auto' }}>
                    {systemAudits.map((log) => (
                      <div className="adv3-list-item" key={log.id}>
                        <div>
                          <strong>{auditActionLabel(log.action)}</strong>
                          <div className="adv3-sub">
                            {log.actor_name ? `${log.actor_name} · ` : ''}
                            {new Date(log.created_at).toLocaleString('mn-MN')}
                          </div>
                        </div>
                        <span className="adv3-tag">{auditTargetLabel(log.target_type)}</span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          {/* TAB 1.5: SHARED CLAN TREE & APPROVALS (Эх мод & Хүсэлтүүд) */}
          {tab === 'ancestry' && (
            <>
              <div className="adv3-head">
                <div>
                  <h1>Холбох хүсэлтүүд</h1>
                  <p className="adv3-sub">Ургийн модонд нэгдэх хүсэлтүүдийг хянаж шийдвэрлэнэ.</p>
                </div>
                <Link href="/tree" className="adv3-btn">
                  🌳 Удмын мод үзэх →
                </Link>
              </div>
              <MongolianOrnamentBand />

              {requestsReady === false && (
                <div className="adv3-warning" role="alert">
                  Зарим хүсэлтийг ачаалж чадсангүй.
                  <button className="adv3-btn" onClick={() => void refreshGlobalAdminData(adminIdentity.role)}>Дахин ачаалах</button>
                </div>
              )}
              {onboardingApiAvailable && (
              <div className="adv3-card" style={{ marginBottom: 16 }}>
                <h3>🧭 Шинэ гишүүний удмаа баталгаажуулах хүсэлтүүд ({onboardingRequests.length})</h3>
                <p className="adv3-sub" style={{ marginTop: -4, marginBottom: 12 }}>
                  Батлахын өмнө гишүүний мэдээлэл, төрөл садны холбоог шалгана уу. Батлахад имэйлтэй төрөл саданд бүртгэл үүснэ.
                </p>
                {onboardingRequests.length === 0 ? (
                  <p className="adv3-sub">Одоогоор хүлээгдэж буй шинэ гишүүний асуумж алга байна.</p>
                ) : (
                  onboardingRequests.map((req) => (
                    <div key={req.id} className="adv3-list-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
                        <div>
                          <strong>
                            {req.last_name ? `${req.last_name} ` : ''}{req.first_name}
                          </strong>{' '}
                          <span className="adv3-tag is-ok">
                            {req.request_kind === 'relatives'
                              ? 'Төрөл нэмэх хүсэлт'
                              : req.claimed_generation
                                ? `${req.claimed_generation}-р үе`
                                : 'Шинэ гишүүн'}
                          </span>
                          <div className="adv3-sub" style={{ margin: '4px 0 0' }}>
                            Аккаунт: <strong>{req.user_email || req.user_display_name}</strong> · Салбар: <strong>{req.branch_name || '—'}</strong> · Тулгуур өвөг: <strong>{req.anchor_name || '—'}</strong>
                          </div>
                          {req.user_note && (
                            <div className="adv3-sub" style={{ margin: '4px 0 0', fontStyle: 'italic' }}>
                              “{req.user_note}”
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="adv3-btn is-primary"
                            disabled={saving}
                            onClick={() => void handleApproveOnboarding(req.id)}
                          >
                            <Check size={14} /> Батлах &amp; Холбох
                          </button>
                          <button
                            type="button"
                            className="adv3-btn"
                            disabled={saving}
                            onClick={() => void handleRejectOnboarding(req.id, false)}
                          >
                            Татгалзах
                          </button>
                          <button
                            type="button"
                            className="adv3-btn is-danger"
                            disabled={saving}
                            onClick={() => void handleRejectOnboarding(req.id, true)}
                          >
                            🚫 Хаах (Ban)
                          </button>
                        </div>
                      </div>
                      {req.relatives && req.relatives.length > 0 && (
                        <div style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--bg)', border: '1px solid var(--goldl)', fontSize: 12.5 }}>
                          <strong style={{ display: 'block', marginBottom: 6 }}>Хамт нэмэх ойрын төрлүүд ({req.relatives.length}):</strong>
                          {req.relatives.map((r, i) => (
                            <div key={i} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', padding: '3px 0' }}>
                              <span className="adv3-tag">{r.relation === 'parent' ? 'Эцэг/Эх' : r.relation === 'spouse' ? 'Хань' : r.relation === 'child' ? 'Хүүхэд' : 'Ах/эгч/дүү'}</span>
                              <strong>{r.last_name ? `${r.last_name} ` : ''}{r.first_name}</strong>
                              {r.email && <span style={{ color: 'var(--pr)' }}>✉️ {r.email} (автомат аккаунт үүснэ)</span>}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
              )}

              {adminIdentity.role === 'SUPER_ADMIN' && mergeCandidates?.target_family && (
                <form className="adv3-card" style={{ marginBottom: 16 }} onSubmit={handleMergeFamily}>
                  <h3 style={{ marginTop: 0 }}>🔀 Бүртгэлтэй гэр бүлийг үндсэн эх модонд нэгтгэх (Merge Family)</h3>
                  <p className="adv3-sub" style={{ marginTop: -4, marginBottom: 12 }}>
                    Тусдаа бүртгэгдсэн гэр бүлийн модыг (<strong>бүх хүн, түүх, зураг, аккаунт гишүүдтэй нь хамт</strong>) үндсэн{' '}
                    <strong>{mergeCandidates.target_family.name}</strong> удмын мод руу бүрэн шилжүүлж холбоно.
                  </p>
                  {mergeCandidates.source_families.length === 0 ? (
                    <p className="adv3-sub">Нэгтгэх боломжтой өөр идэвхтэй гэр бүл одоогоор алга байна.</p>
                  ) : (() => {
                    const selectedSrcFam = mergeCandidates.source_families.find((f) => f.id === mergeSourceFamilyId) || mergeCandidates.source_families[0];
                    const srcPersons = selectedSrcFam?.persons ?? [];
                    const tgtPersons = mergeCandidates.target_family.persons;
                    return (
                      <>
                        <div className="adv3-form-grid">
                          <label>
                            Нэгтгэх эх гэр бүл
                            <select
                              value={selectedSrcFam?.id || ''}
                              onChange={(e) => {
                                const nextFamId = e.target.value;
                                setMergeSourceFamilyId(nextFamId);
                                const fam = mergeCandidates.source_families.find((f) => f.id === nextFamId);
                                setMergeSourcePersonId(fam?.persons[0]?.id || '');
                              }}
                              disabled={mergeBusy}
                            >
                              {mergeCandidates.source_families.map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name} ({f.person_count} хүн · {f.member_count} аккаунт)
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            Холбох арга (Горим)
                            <select
                              value={mergeMode}
                              onChange={(e) => setMergeMode(e.target.value as MergeMode)}
                              disabled={mergeBusy}
                            >
                              <option value="attach_child">Хүүхэд болгож доор нь холбох (Эцэг/Эх → Хүүхэд)</option>
                              <option value="merge_duplicate">Ижил давхардсан хүнийг нэгтгэх (Duplicate Merge)</option>
                              <option value="attach_spouse">Хань болгож холбох (Гэрлэлт ⚭)</option>
                              <option value="bridge_parent">Дунд үеийн эцэг/эхээр холбох (Bridge Parent)</option>
                            </select>
                          </label>
                          <label>
                            Эх гэр бүлээс сонгох хүн
                            <select
                              value={mergeSourcePersonId}
                              onChange={(e) => setMergeSourcePersonId(e.target.value)}
                              disabled={mergeBusy || srcPersons.length === 0}
                            >
                              {srcPersons.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}{p.birth_year ? ` (${p.birth_year})` : ''}{p.has_account ? ' · Аккаунттай' : ''}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            {mergeCandidates.target_family.name} дахь тулгуур хүн
                            <select
                              value={mergeTargetPersonId}
                              onChange={(e) => setMergeTargetPersonId(e.target.value)}
                              disabled={mergeBusy || tgtPersons.length === 0}
                            >
                              {tgtPersons.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}{p.birth_year ? ` (${p.birth_year})` : ''}{p.has_account ? ' · Аккаунттай' : ''}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>

                        {mergeMode === 'bridge_parent' && (
                          <div style={{ marginTop: 12, padding: 12, borderRadius: 12, border: '1px solid var(--goldl)', background: 'var(--bg)' }}>
                            <strong style={{ display: 'block', marginBottom: 8, fontSize: 13 }}>
                              Дунд үед шинээр нэмэх эцэг/эхийн мэдээлэл
                            </strong>
                            <div className="adv3-form-grid">
                              <label>
                                Овог
                                <input value={bridgeLastName} onChange={(e) => setBridgeLastName(e.target.value)} placeholder="Овог" disabled={mergeBusy} />
                              </label>
                              <label>
                                Нэр *
                                <input required value={bridgeFirstName} onChange={(e) => setBridgeFirstName(e.target.value)} placeholder="Жишээ: Сүрэн" disabled={mergeBusy} />
                              </label>
                              <label>
                                Хүйс
                                <select value={bridgeGender} onChange={(e) => setBridgeGender(e.target.value as 'male' | 'female' | 'unknown')} disabled={mergeBusy}>
                                  <option value="male">Эрэгтэй</option>
                                  <option value="female">Эмэгтэй</option>
                                  <option value="unknown">Тодорхойгүй</option>
                                </select>
                              </label>
                              <label>
                                Имэйл (заавал биш — автомат аккаунт)
                                <input type="email" value={bridgeEmail} onChange={(e) => setBridgeEmail(e.target.value)} placeholder="suren@example.com" disabled={mergeBusy} />
                              </label>
                            </div>
                          </div>
                        )}

                        <div style={{ marginTop: 14, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                          <button
                            type="submit"
                            className="adv3-btn is-primary"
                            disabled={mergeBusy || !mergeSourcePersonId || !mergeTargetPersonId}
                          >
                            <Link2 size={14} /> {mergeBusy ? 'Нэгтгэж байна…' : 'Үндсэн модонд нэгтгэх'}
                          </button>
                          <span className="adv3-sub" style={{ margin: 0 }}>
                            Нэгтгэсний дараа эх гэр бүлийн орчин архивлагдаж, бүх хүн нэг модонд харагдана.
                          </span>
                        </div>
                      </>
                    );
                  })()}
                </form>
              )}

              <div className="adv3-card" style={{ marginBottom: 16 }}>
                <h3>Хүлээгдэж буй гэр бүл холбох хүсэлтүүд ({pendingConnections.length})</h3>
                {pendingConnections.length === 0 ? (
                  <p className="adv3-sub">Одоогоор хүлээгдэж буй гэр бүл холбох хүсэлт алга байна.</p>
                ) : (
                  pendingConnections.map((conn) => (
                    <div className="adv3-list-item" key={conn.family_id} style={{ alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                      <div>
                        <strong>{conn.family_name || 'Шинэ гэр бүл'}</strong> — <span>{conn.person_name}</span> → <strong>{conn.target_name}</strong>
                        <div className="adv3-sub" style={{ margin: 0 }}>
                          Хүсэлт илгээсэн: {conn.requested_by_name || 'Хэрэглэгч'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          className="adv3-btn is-primary"
                          disabled={saving}
                          onClick={() => void handleDecideRootConnection(conn.family_id, true)}
                        >
                          <Check size={14} /> Батлах
                        </button>
                        <button
                          type="button"
                          className="adv3-btn is-danger"
                          disabled={saving}
                          onClick={() => void handleDecideRootConnection(conn.family_id, false)}
                        >
                          Татгалзах
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="adv3-card">
                <h3>Хувь хүний холбогдох хүсэлтүүд</h3>
                <SharedAncestryReview onApproved={() => { if (adminIdentity) void refreshGlobalAdminData(adminIdentity.role); }} />
              </div>
            </>
          )}

          {/* TAB 2: PEOPLE & ORPHAN LINKER & DIFF/UNDO */}
          {tab === 'people' && (
            <>
              <div className="adv3-head">
                <div>
                  <h1>Хүмүүс ба холбоос</h1>
                  <p className="adv3-sub">Хүний мэдээллийг засаж, гэр бүлийн холбоосыг бүртгэнэ.</p>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {adminIdentity.role === 'SUPER_ADMIN' && (
                    <button
                      type="button"
                      className={`adv3-btn${duplicateCandidates.length > 0 ? ' is-primary' : ''}`}
                      onClick={() => setShowDuplicatePanel((v) => !v)}
                    >
                      <GitMerge size={15} /> Давхардал нэгтгэх ({duplicateCandidates.length})
                    </button>
                  )}
                  <button type="button" className="adv3-btn is-primary" onClick={() => setShowAddPerson((v) => !v)}>
                    <Plus size={15} /> {showAddPerson ? 'Хаах' : 'Хүн нэмэх'}
                  </button>
                </div>
              </div>
              <MongolianOrnamentBand />

              {!showDuplicatePanel && duplicateCandidates.length > 0 && adminIdentity.role === 'SUPER_ADMIN' && (
                <div className="adv3-card" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <span>
                    <strong>Давхардсан хүн илэрлээ ({duplicateCandidates.length}):</strong>{' '}
                    {duplicateCandidates.map((pair) => `${personName(pair.personA as Person)} ↔ ${personName(pair.personB as Person)}`).join(', ')}
                  </span>
                  <button type="button" className="adv3-btn is-primary" onClick={() => setShowDuplicatePanel(true)}>
                    <GitMerge size={14} /> 1 хүн болгож нэгтгэх →
                  </button>
                </div>
              )}

              {showDuplicatePanel && adminIdentity.role === 'SUPER_ADMIN' && (
                <section className="adv3-card" style={{ marginBottom: 16 }}>
                  <h3 style={{ marginTop: 0 }}>🔍 Давхардсан хүн илрүүлэх &amp; 1-Click Нэгтгэх</h3>
                  <p className="adv3-sub" style={{ marginTop: 0 }}>
                    Давхардсан хоёр хүнийг нэгтгэхэд бүх эцэг/эх-хүүхдийн холбоос, гэрлэлт, намтар, дурсамж, үйл явдал алдагдахгүйгээр үндсэн хүн рүү шилжинэ.
                  </p>

                  {duplicateCandidates.length === 0 ? (
                    <p className="adv3-sub" style={{ marginBottom: 14 }}>
                      ✅ Автоматаар илэрсэн ижил нэртэй давхардсан хүн одоогоор алга байна. Хэрэв өөр бичлэгтэй давхардал байвал доороос гараар сонгож нэгтгэж болно.
                    </p>
                  ) : (
                    <div style={{ display: 'grid', gap: 10, marginBottom: 16 }}>
                      {duplicateCandidates.map((pair) => (
                        <div
                          key={`${pair.personA.id}-${pair.personB.id}`}
                          className="adv3-list-item"
                          style={{ alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
                        >
                          <div>
                            <strong>
                              {personName(pair.personA as Person)} ↔ {personName(pair.personB as Person)}
                            </strong>
                            <div className="adv3-sub">
                              Төстэй байдал: <strong>{pair.similarityScore}%</strong> · {pair.reasons.join(' · ')}
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="adv3-btn is-primary"
                              disabled={dupMergeBusy}
                              onClick={() => void handleMergeDuplicatePersons(pair.personA.id, pair.personB.id)}
                            >
                              «{pair.personA.first_name}»-г үлдээж нэгтгэх
                            </button>
                            <button
                              type="button"
                              className="adv3-btn"
                              disabled={dupMergeBusy}
                              onClick={() => void handleMergeDuplicatePersons(pair.personB.id, pair.personA.id)}
                            >
                              «{pair.personB.first_name}»-г үлдээж нэгтгэх
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div style={{ borderTop: '1px solid var(--goldl)', paddingTop: 12 }}>
                    <strong style={{ display: 'block', fontSize: 13.5, marginBottom: 8 }}>Гараар 2 хүн сонгож нэгтгэх:</strong>
                    <div className="adv3-form-grid">
                      <label>
                        Үлдэх үндсэн хүн
                        <select
                          value={manualPrimaryId}
                          onChange={(e) => setManualPrimaryId(e.target.value)}
                          disabled={dupMergeBusy}
                        >
                          <option value="">Үндсэн хүн сонгох…</option>
                          {activePeople.map((p) => (
                            <option key={p.id} value={p.id}>
                              {personName(p)}{p.birth_date ? ` (${p.birth_date.slice(0, 4)})` : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Нэгтгэгдээд устах давхардал
                        <select
                          value={manualDupId}
                          onChange={(e) => setManualDupId(e.target.value)}
                          disabled={dupMergeBusy}
                        >
                          <option value="">Давхардсан хүн сонгох…</option>
                          {activePeople
                            .filter((p) => p.id !== manualPrimaryId)
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {personName(p)}{p.birth_date ? ` (${p.birth_date.slice(0, 4)})` : ''}
                              </option>
                            ))}
                        </select>
                      </label>
                    </div>
                    <div style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="adv3-btn is-primary"
                        disabled={dupMergeBusy || !manualPrimaryId || !manualDupId || manualPrimaryId === manualDupId}
                        onClick={() => void handleMergeDuplicatePersons(manualPrimaryId, manualDupId)}
                      >
                        <GitMerge size={14} /> {dupMergeBusy ? 'Нэгтгэж байна…' : 'Сонгосон 2 хүнийг нэгтгэх'}
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {showAddPerson && (
                <form className="adv3-card" style={{ marginBottom: 16 }} onSubmit={handleAddPerson}>
                  <h3>Шинэ хүн бүртгэх</h3>
                  <div className="adv3-form-grid">
                    <label>
                      Овог
                      <input value={newPersonForm.last_name} onChange={(e) => setNewPersonForm({ ...newPersonForm, last_name: e.target.value })} placeholder="Гуулин" />
                    </label>
                    <label>
                      Нэр *
                      <input required value={newPersonForm.first_name} onChange={(e) => setNewPersonForm({ ...newPersonForm, first_name: e.target.value })} placeholder="Нэр" />
                    </label>
                    <label>
                      Хүйс
                      <select value={newPersonForm.gender} onChange={(e) => setNewPersonForm({ ...newPersonForm, gender: e.target.value })}>
                        <option value="male">Эрэгтэй</option>
                        <option value="female">Эмэгтэй</option>
                        <option value="unknown">Тодорхойгүй</option>
                      </select>
                    </label>
                    <div style={{ gridColumn: '1 / -1' }}>
                      <span style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: 'var(--gt)', marginBottom: 4 }}>
                        Төрсөн огноо (Он эсвэл Он-Сар-Өдөр)
                      </span>
                      <SmartDateInput
                        value={newPersonForm.birth_date}
                        onChange={(val) => setNewPersonForm({ ...newPersonForm, birth_date: val })}
                        disabled={saving}
                      />
                    </div>
                    <label>
                      Төрсөн газар
                      <input value={newPersonForm.birth_place} onChange={(e) => setNewPersonForm({ ...newPersonForm, birth_place: e.target.value })} placeholder="Архангай" />
                    </label>
                  </div>
                  <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
                    <button type="submit" className="adv3-btn is-primary" disabled={saving}>Бүртгэх</button>
                    <button type="button" className="adv3-btn" onClick={() => setShowAddPerson(false)}>Болих</button>
                  </div>
                </form>
              )}

              <div className="adv3-toolbar">
                <div className="hush-seg" role="group" aria-label="Хүмүүс шүүх">
                  <button type="button" className={peopleFilter === 'all' ? 'is-on' : ''} onClick={() => setPeopleFilter('all')}>
                    Бүгд ({activePeople.length})
                  </button>
                  <button type="button" className={peopleFilter === 'incomplete' ? 'is-on' : ''} onClick={() => setPeopleFilter('incomplete')}>
                    Мэдээлэл дутуу ({incompletePeople.length})
                  </button>
                  <button type="button" className={peopleFilter === 'unconnected' ? 'is-on' : ''} onClick={() => setPeopleFilter('unconnected')}>
                    Холбогдоогүй ({orphanPeople.length})
                  </button>
                </div>
                <input
                  className="adv3-search"
                  type="search"
                  aria-label="Хүний нэрээр хайх" placeholder="Нэрээр хайх…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>

              <div className="adv3-card">
                <div className="adv3-table-wrap">
                  {!filteredPeople.length && (
                    <p role="status">{loading ? 'Ачаалж байна…' : familyUnavailable ? 'Мэдээлэл бүрэн ирсэнгүй.' : 'Тохирох хүн олдсонгүй.'}</p>
                  )}
                  <table className="adv3-table">
                    <thead>
                      <tr>
                        <th>ХҮН</th>
                        <th>ХҮЙС</th>
                        <th>ОГНОО / НУТАГ</th>
                        <th>БҮРЭН БАЙДАЛ</th>
                        <th>ТӨЛӨВ</th>
                        <th>ҮЙЛДЭЛ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredPeople.map((p) => {
                        const pct = completenessScore(p);
                        const isOrphan = !connectedIds.has(p.id);
                        const gen = generationByPersonId.get(p.id);
                        const isPlaceholder = p.first_name.trim() === 'Тодорхойгүй' && !(p.last_name || '').trim();
                        return (
                          <tr key={p.id} className={isOrphan ? 'is-orphan' : ''}>
                            <td>
                              <div className="adv3-person-cell">
                                <span className={`adv3-av ${p.gender === 'female' ? 'is-female' : ''}`}>
                                  <ProfilePhoto
                                    url={p.profile_photo_url}
                                    name={personName(p)}
                                    fallback={(p.first_name || '?').slice(0, 1).toUpperCase()}
                                    className="adv3-av-photo"
                                  />
                                </span>
                                <div>
                                  <strong>{personName(p)}</strong>{' '}
                                  {gen !== undefined && !isOrphan && (
                                    <span className="adv3-tag" style={{ fontSize: 11, padding: '1px 7px' }}>{gen}-р үе</span>
                                  )}
                                  <div className="adv3-sub" style={{ margin: 0, fontSize: 12 }}>
                                    {isPlaceholder ? 'Дунд үе · Нэр оруулах шаардлагатай' : p.is_alive ? 'Амьд сэрүүн' : 'Бурхан болсон'}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td>{genderLabel(p.gender)}</td>
                            <td>
                              {p.birth_date ? p.birth_date.slice(0, 4) : '—'}
                              {p.birth_place ? ` · ${p.birth_place}` : ''}
                            </td>
                            <td>
                              <span className="adv3-bar"><i style={{ width: `${pct}%` }} /></span>
                              {pct}%
                            </td>
                            <td>
                              {isOrphan ? (
                                <span className="adv3-tag is-danger">Холбогдоогүй</span>
                              ) : !p.profile_photo_url ? (
                                <span className="adv3-tag is-warn">Зураг дутуу</span>
                              ) : (
                                <span className="adv3-tag is-ok">Холбогдсон</span>
                              )}
                            </td>
                            <td>
                              <div className="adv3-actions">
                                <label className="adv3-btn" title="Зураг шууд оруулах">
                                  <Camera size={13} /> Зураг
                                  <input
                                    type="file"
                                    accept={IMAGE_ACCEPT}
                                    hidden
                                    onChange={(e) => {
                                      const f = e.target.files?.[0];
                                      e.target.value = '';
                                      if (f) void handleDirectPhotoUpload(p, f, Date.now());
                                    }}
                                  />
                                </label>
                                <button type="button" className="adv3-btn" onClick={() => openEdit(p)}>
                                  Засах
                                </button>
                                <button
                                  type="button"
                                  className={`adv3-btn${isOrphan ? ' is-primary' : ''}`}
                                  onClick={() => {
                                    setLinkingPerson(p);
                                    setLinkTargetIds([]);
                                    setEditingPerson(null);
                                    const currentGen = generationByPersonId.get(p.id) ?? 2;
                                    setAdminTargetGeneration(Math.max(2, Math.min(10, currentGen)));
                                  }}
                                >
                                  <Link2 size={13} /> {isOrphan ? 'Холбох' : 'Холбоос'}
                                </button>
                                <button type="button" className="adv3-btn" onClick={() => tempArchivePerson(p)} title="Түр архивлах">
                                  <Archive size={13} /> Архив
                                </button>
                                <button type="button" className="adv3-btn is-danger" disabled={saving} onClick={() => void handleDeletePerson(p)} title="Хогийн сав руу устгах">
                                  <Trash2 size={13} /> Устгах
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Inline Direct Person Editor + Before/After Diff */}
                {editingPerson && (
                  <form ref={editorRef} tabIndex={-1} className="adv3-editor-drawer" onSubmit={prepareDiff}>
                    <h3>{personName(editingPerson)} — Шууд засах</h3>
                    <div className="adv3-form-grid">
                      <label>Овог<input value={editForm.last_name} onChange={(e) => setEditForm({ ...editForm, last_name: e.target.value })} /></label>
                      <label>Нэр<input required value={editForm.first_name} onChange={(e) => setEditForm({ ...editForm, first_name: e.target.value })} /></label>
                      <label>
                        Хүйс
                        <select value={editForm.gender} onChange={(e) => setEditForm({ ...editForm, gender: e.target.value })}>
                          <option value="male">Эрэгтэй</option>
                          <option value="female">Эмэгтэй</option>
                          <option value="unknown">Тодорхойгүй</option>
                        </select>
                      </label>
                      <div style={{ gridColumn: '1 / -1' }}>
                        <span style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: 'var(--gt)', marginBottom: 4 }}>
                          Төрсөн огноо (Он эсвэл Он-Сар-Өдөр)
                        </span>
                        <SmartDateInput
                          value={editForm.birth_date}
                          onChange={(val) => setEditForm({ ...editForm, birth_date: val })}
                          disabled={saving}
                        />
                      </div>
                      <label>Төрсөн газар<input value={editForm.birth_place} onChange={(e) => setEditForm({ ...editForm, birth_place: e.target.value })} /></label>
                    </div>
                    <label style={{ display: 'block', marginTop: 10, fontSize: 12.5, fontWeight: 700, color: 'var(--gt)' }}>
                      Товч намтар
                      <textarea rows={2} value={editForm.short_description} onChange={(e) => setEditForm({ ...editForm, short_description: e.target.value })} />
                    </label>
                    <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
                      <button type="submit" className="adv3-btn is-primary">Өөрчлөлтийг шалгах (Diff)</button>
                      <button type="button" className="adv3-btn" onClick={() => { setEditingPerson(null); setPendingDiff(null); }}>Хаах</button>
                    </div>

                    {pendingDiff && (
                      <div className="adv3-diff">
                        <span><strong>Өмнө / Дараа шалгалт:</strong> {pendingDiff.summary}</span>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button type="button" className="adv3-btn is-primary" disabled={saving} onClick={() => void commitDiff()}>
                            <Check size={14} /> Батлаад хадгалах
                          </button>
                          <button type="button" className="adv3-btn" onClick={() => setPendingDiff(null)}>Болих</button>
                        </div>
                      </div>
                    )}
                  </form>
                )}

                {/* Universal Multi-Link Relationship Manager Panel (Parents, Spouses, Unlimited Children) */}
                {linkingPerson && (
                    <form ref={editorRef} tabIndex={-1} className="adv3-editor-drawer" onSubmit={handleLinkOrphan}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                        <h3 style={{ margin: 0 }}>🔗 {personName(linkingPerson)} — Удмын холбоосууд</h3>
                        <button type="button" className="adv3-btn" onClick={() => { setLinkingPerson(null); setLinkTargetIds([]); }}>Хаах</button>
                      </div>

                      {/* Direct Generation Selector (Move UP or DOWN freely) & Re-Parent */}
                      <div style={{ marginBottom: 14, padding: 12, borderRadius: 12, background: 'var(--bg2)', border: '1px solid var(--goldl)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                          <strong style={{ fontSize: 13, color: 'var(--hd)' }}>
                            ↕ Үе сонгох (дээш / доош шилжүүлэх)
                          </strong>
                          {generationByPersonId.get(linkingPerson.id) !== undefined && (
                            <span className="adv3-tag is-ok">
                              Одоогийн үе: {generationByPersonId.get(linkingPerson.id)}-р үе
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <select
                            aria-label="Шилжүүлэх үе сонгох"
                            value={adminTargetGeneration}
                            onChange={(e) => setAdminTargetGeneration(Number(e.target.value))}
                            disabled={saving}
                            style={{ minHeight: 38, padding: '6px 12px', borderRadius: 10, border: '1px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', fontWeight: 700, fontSize: 13 }}
                          >
                            {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((g) => (
                              <option key={g} value={g}>{g}-р үе</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="adv3-btn is-primary"
                            disabled={saving || adminTargetGeneration === generationByPersonId.get(linkingPerson.id)}
                            onClick={() => void handleAdminSetGeneration()}
                          >
                            Үе хадгалах
                          </button>
                          <select
                            aria-label="Өөр эцэг/эх рүү шилжүүлэх"
                            value={adminReparentTargetId}
                            onChange={(e) => setAdminReparentTargetId(e.target.value)}
                            disabled={saving}
                            style={{ minHeight: 38, padding: '6px 10px', borderRadius: 10, border: '1px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', fontSize: 12.5 }}
                          >
                            <option value="">Эсвэл өөр эцэг/эх сонгох…</option>
                            {activePeople
                              .filter((x) => x.id !== linkingPerson.id)
                              .map((x) => (
                                <option key={x.id} value={x.id}>{personName(x)}</option>
                              ))}
                          </select>
                          {adminReparentTargetId && (
                            <button
                              type="button"
                              className="adv3-btn"
                              disabled={saving}
                              onClick={() => void handleAdminReparentPerson()}
                            >
                              Шилжүүлэх
                            </button>
                          )}
                        </div>
                        <p className="adv3-sub" style={{ margin: '8px 0 0', fontSize: 11.5 }}>
                          Доошлуулбал дунд нь «Тодорхойгүй» үе автоматаар үүснэ (дараа нь нэр/мэдээллийг нь нөхөж болно). Буцааж дээшлүүлбэл хоосон «Тодорхойгүй» автоматаар цэвэрлэгдэнэ.
                        </p>
                      </div>

                      {/* Existing Relationships with 1-Click Unlink */}
                      <div style={{ display: 'grid', gap: 8, marginBottom: 14, padding: 12, borderRadius: 12, background: 'var(--bg2)', border: '1px solid var(--goldl)' }}>
                        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--gt)' }}>Одоо байгаа холбоосууд:</div>
                        {parentEdges.length === 0 && marriageEdges.length === 0 && childEdges.length === 0 ? (
                          <span className="adv3-sub" style={{ margin: 0 }}>Одоогоор ямар ч холбоос үүсээгүй байна.</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                            {parentEdges.map((edge) => {
                              const parent = personMap.get(edge.parent_id);
                              return (
                                <span key={edge.id} className="adv3-tag is-ok" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                  Эцэг/Эх: {parent ? personName(parent) : 'Хүн'}
                                  <button type="button" onClick={() => void handleRemoveParentChild(edge.id)} style={{ border: 0, background: 'transparent', cursor: 'pointer', color: 'inherit', fontWeight: 700 }} title="Холбоог салгах">×</button>
                                </span>
                              );
                            })}
                            {marriageEdges.map((m) => {
                              const sp = personMap.get(m.person_1_id === linkingPerson.id ? m.person_2_id : m.person_1_id);
                              return (
                                <span key={m.id} className="adv3-tag is-warn" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                  ⚭ Хань: {sp ? personName(sp) : 'Хүн'}
                                  <button type="button" onClick={() => void handleRemoveMarriage(m.id)} style={{ border: 0, background: 'transparent', cursor: 'pointer', color: 'inherit', fontWeight: 700 }} title="Гэрлэлтийг салгах">×</button>
                                </span>
                              );
                            })}
                            {childEdges.map((edge) => {
                              const child = personMap.get(edge.child_id);
                              return (
                                <span key={edge.id} className="adv3-tag" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                  Хүүхэд: {child ? personName(child) : 'Хүн'}
                                  <button type="button" onClick={() => void handleRemoveParentChild(edge.id)} style={{ border: 0, background: 'transparent', cursor: 'pointer', color: 'inherit', fontWeight: 700 }} title="Холбоог салгах">×</button>
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Multi-Select Add Relationships */}
                      <div className="adv3-form-grid">
                        <label style={{ gridColumn: '1 / -1' }}>
                          Шинэ холбоо нэмэх (Олон хүн зэрэг чагталж болно)
                          <select
                            value={linkRelation}
                            onChange={(e) => {
                              setLinkRelation(e.target.value as 'parent_of' | 'child_of' | 'spouse_of');
                              setLinkTargetIds([]);
                            }}
                          >
                            <option value="parent_of">👶 {personName(linkingPerson)}-ийн ХҮҮХДҮҮДИЙГ сонгож холбох (4, 6, 10 хүүхэд ч зэрэг болно)</option>
                            <option value="child_of">👑 {personName(linkingPerson)}-ийн ЭЦЭГ / ЭХИЙГ сонгож холбох</option>
                            <option value="spouse_of">⚭ {personName(linkingPerson)}-ийн ХАНИЙГ сонгож холбох</option>
                          </select>
                        </label>
                      </div>

                      {linkRelation === 'parent_of' && spouseNames.length > 0 && (
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, fontSize: 13, fontWeight: 600, color: 'var(--hd)', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={alsoLinkSpouse}
                            onChange={(e) => setAlsoLinkSpouse(e.target.checked)}
                            style={{ width: 16, height: 16 }}
                          />
                          Хань ({spouseNames.join(', ')})-тай нь мөн адил эцэг/эхээр зэрэг холбох
                        </label>
                      )}

                      <div
                        style={{
                          marginTop: 10,
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
                          gap: 8,
                          maxHeight: 220,
                          overflowY: 'auto',
                          padding: 10,
                          borderRadius: 12,
                          border: '1px solid var(--goldl)',
                          background: 'var(--bg)',
                        }}
                      >
                        {activePeople
                          .filter((x) => x.id !== linkingPerson.id)
                          .map((x) => {
                            const checked = linkTargetIds.includes(x.id);
                            return (
                              <label
                                key={x.id}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 8,
                                  padding: '8px 10px',
                                  borderRadius: 10,
                                  border: checked ? '1.5px solid var(--pr)' : '1px solid var(--goldl)',
                                  background: checked ? 'color-mix(in srgb, var(--pr) 10%, var(--card))' : 'var(--card)',
                                  cursor: 'pointer',
                                  fontSize: 13,
                                  fontWeight: 600,
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleLinkTarget(x.id)}
                                  style={{ width: 16, height: 16 }}
                                />
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {personName(x)}
                                </span>
                              </label>
                            );
                          })}
                      </div>

                      <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button type="submit" className="adv3-btn is-primary" disabled={saving || linkTargetIds.length === 0}>
                          {saving ? 'Холбож байна…' : `Сонгосон ${linkTargetIds.length} хүнийг модонд холбох`}
                        </button>
                        <button type="button" className="adv3-btn" onClick={() => { setLinkingPerson(null); setLinkTargetIds([]); }}>Болих</button>
                      </div>
                    </form>
                )}
              </div>
            </>
          )}

          {/* TAB 3: MEMBERS & INVITATIONS */}
          {tab === 'members' && (
            <>
              <div className="adv3-head">
                <div>
                  <h1>Гишүүд ба урилга</h1>
                </div>
              </div>
              <MongolianOrnamentBand />

              <form className="adv3-card" style={{ marginBottom: 16 }} onSubmit={sendInvitation}>
                <h3>Шинэ гишүүн урих</h3>
                <div className="adv3-form-grid">
                  <label>
                    Имэйл хаяг
                    <input
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="name@example.com"
                    />
                  </label>
                  <label>
                    Эрхийн түвшин
                    <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'editor' | 'member')}>
                      <option value="editor">Засагч (Хүн нэмэх / засах)</option>
                      <option value="member">Гишүүн (Харах)</option>
                    </select>
                  </label>
                </div>
                <div style={{ marginTop: 12 }}>
                  <button type="submit" className="adv3-btn is-primary" disabled={inviteBusy || !inviteEmail.trim()}>
                    <Plus size={14} /> {inviteBusy ? 'Илгээж байна…' : 'Урилга илгээх'}
                  </button>
                </div>
              </form>

              <div className="adv3-card">
                <h3>Идэвхтэй гишүүд ({members.length})</h3>
                {members.length === 0 ? (
                  <p className="adv3-sub">Гишүүн алга.</p>
                ) : (
                  members.map((m) => {
                    const locked = m.role === 'owner' || m.user_id === adminIdentity.id;
                    return (
                      <div className="adv3-list-item" key={m.user_id}>
                        <div>
                          <strong>{m.display_name || m.email || 'Гишүүн'}</strong>
                          <div className="adv3-sub" style={{ margin: 0 }}>{m.email || 'Бүртгэлтэй аккаунт'}</div>
                        </div>
                        {currentFamily?.role === 'owner' && !locked ? (
                          <select
                            aria-label={`${m.display_name || 'Гишүүн'}-ийн эрх`}
                            value={m.role === 'editor' ? 'editor' : 'member'}
                            disabled={saving}
                            onChange={(e) => void handleUpdateMemberRole(m.user_id, e.target.value as 'editor' | 'member')}
                            style={{ minHeight: 34, padding: '4px 10px', borderRadius: 10, border: '1px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', fontWeight: 700, fontSize: 12.5 }}
                          >
                            <option value="editor">Засагч</option>
                            <option value="member">Гишүүн</option>
                          </select>
                        ) : (
                          <span className="adv3-tag is-ok">{m.role === 'owner' ? 'Эзэмшигч' : m.role === 'editor' ? 'Засагч' : 'Гишүүн'}</span>
                        )}
                      </div>
                    );
                  })
                )}
                {invitations.length > 0 && (
                  <>
                    <h3 style={{ marginTop: 18 }}>Хүлээгдэж буй урилга ({invitations.length})</h3>
                    {invitations.map((inv) => (
                      <div className="adv3-list-item" key={inv.id} style={{ flexWrap: 'wrap', gap: 8 }}>
                        <div>
                          <strong>{inv.email}</strong>
                          <div className="adv3-sub" style={{ margin: 0 }}>Хүчинтэй: {new Date(inv.expires_at).toLocaleDateString('mn-MN')}</div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="adv3-tag is-warn">{inv.role === 'editor' ? 'Засагч' : 'Гишүүн'}</span>
                          <button
                            type="button"
                            className="adv3-btn is-danger"
                            disabled={saving}
                            onClick={() => void handleRevokeInvitation(inv.id)}
                          >
                            Цуцлах
                          </button>
                        </div>
                      </div>
                    ))}
                  </>
                )}
                <div style={{ marginTop: 14 }}>
                  <Link href={`/admin/members?family=${encodeURIComponent(familyId)}`} className="adv3-btn">
                    Бүх хүсэлт →
                  </Link>
                </div>
              </div>
            </>
          )}

          {/* TAB 4: DONATION INFO, ANNOUNCEMENTS & CONTENT */}
          {tab === 'content' && (
            <>
              <div className="adv3-head">
                <div>
                  <h1>Данс ба мэдэгдэл</h1>
                </div>
              </div>
              <MongolianOrnamentBand />

              {adminIdentity.role === 'SUPER_ADMIN' && (
                <form className="adv3-card" style={{ marginBottom: 18 }} onSubmit={handleSaveDonationInfo}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
                    <div>
                      <h3 style={{ margin: 0 }}>💳 Хандивын данс</h3>
                    </div>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 700, cursor: 'pointer', padding: '6px 12px', borderRadius: 10, border: '1px solid var(--goldl)', background: 'var(--bg)' }}>
                      <input
                        type="checkbox"
                        checked={donationForm.is_published}
                        onChange={(e) => setDonationForm({ ...donationForm, is_published: e.target.checked })}
                        style={{ width: 17, height: 17 }}
                      />
                      <span>{donationForm.is_published ? '🟢 Дээд буланд харуулж байна' : '⚪ Нуугдсан (харагдахгүй)'}</span>
                    </label>
                  </div>

                  {/* Live Banner Preview */}
                  <div
                    style={{
                      padding: '10px 14px',
                      borderRadius: 10,
                      marginBottom: 14,
                      background: donationForm.is_published ? 'var(--published-bg)' : 'var(--bg)',
                      color: donationForm.is_published ? 'var(--published-ink)' : 'var(--gt)',
                      border: '1px solid var(--goldl)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                      fontSize: 12.5,
                    }}
                  >
                    <span>
                      <strong>{donationForm.title || 'Ургийн сангийн хандив'}</strong>
                      {donationForm.purpose ? ` · ${donationForm.purpose}` : ''}
                    </span>
                    <span>
                      {donationForm.bank_name ? `${donationForm.bank_name} · ` : ''}
                      {donationForm.account_name ? `${donationForm.account_name} · ` : ''}
                      <strong>Данс {donationForm.account_number || '—'}</strong> {donationForm.currency || 'MNT'}
                    </span>
                  </div>

                  <div className="adv3-form-grid">
                    <label>
                      Гарчиг
                      <input
                        value={donationForm.title}
                        onChange={(e) => setDonationForm({ ...donationForm, title: e.target.value })}
                        placeholder="Жишээ: Гуулингийнхны өвийн сан"
                        maxLength={180}
                      />
                    </label>
                    <label>
                      Банкны нэр
                      <input
                        value={donationForm.bank_name}
                        onChange={(e) => setDonationForm({ ...donationForm, bank_name: e.target.value })}
                        placeholder="Жишээ: ГОЛОМТ БАНК / ХААН БАНК"
                        maxLength={120}
                      />
                    </label>
                    <label>
                      Данс эзэмшигчийн нэр
                      <input
                        value={donationForm.account_name}
                        onChange={(e) => setDonationForm({ ...donationForm, account_name: e.target.value })}
                        placeholder="Овог Нэр"
                        maxLength={180}
                      />
                    </label>
                    <label>
                      Дансны дугаар
                      <input
                        value={donationForm.account_number}
                        onChange={(e) => setDonationForm({ ...donationForm, account_number: e.target.value })}
                        placeholder="3100..."
                        maxLength={80}
                      />
                    </label>
                    <label>
                      Валют (3 үсэг)
                      <input
                        value={donationForm.currency}
                        onChange={(e) => setDonationForm({ ...donationForm, currency: e.target.value.toUpperCase() })}
                        placeholder="MNT"
                        maxLength={3}
                      />
                    </label>
                    <label className="adv3-form-span-full">
                      Зорилго / Тайлбар
                      <input
                        value={donationForm.purpose}
                        onChange={(e) => setDonationForm({ ...donationForm, purpose: e.target.value })}
                        placeholder="Ургийн баяр, удмын ном хэвлэх сан..."
                        maxLength={400}
                      />
                    </label>
                  </div>

                  <div style={{ marginTop: 16, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button type="submit" className="adv3-btn is-primary" disabled={donationSaving} style={{ minHeight: 42, padding: '0 20px' }}>
                      <Check size={15} /> {donationSaving ? 'Хадгалж байна…' : 'Дансны мэдээлэл хадгалах'}
                    </button>
                  </div>
                </form>
              )}

              <div className="adv3-announcements-wrap" style={{ marginBottom: 20 }}>
                <AdminAnnouncements canEdit={adminIdentity.role === 'SUPER_ADMIN' || adminIdentity.role === 'ADMIN'} />
              </div>

              <div className="adv3-kpi-grid">
                <Link href={`/stories?family=${encodeURIComponent(familyId)}`} className="adv3-card" style={{ textDecoration: 'none' }}>
                  <h3>📖 Манай түүх</h3>
                  <p className="adv3-sub">Намтар, аман түүх, ярилцлага хянах →</p>
                </Link>
                <Link href={`/memories?family=${encodeURIComponent(familyId)}`} className="adv3-card" style={{ textDecoration: 'none' }}>
                  <h3>📸 Дурсамж</h3>
                  <p className="adv3-sub">Цомог ба танигдаагүй зураг хянах →</p>
                </Link>
                <Link href={`/archives?family=${encodeURIComponent(familyId)}`} className="adv3-card" style={{ textDecoration: 'none' }}>
                  <h3>🗂️ Архив</h3>
                  <p className="adv3-sub">Эх сурвалж, баримт баталгаажуулах →</p>
                </Link>
              </div>
            </>
          )}

          {/* TAB 5: PERMISSIONS & SETTINGS */}
          {tab === 'settings' && (
            <>
              <div className="adv3-head">
                <div>
                  <h1>Эрх ба тохиргоо</h1>
                </div>
              </div>
              <MongolianOrnamentBand />

              {adminIdentity.role === 'SUPER_ADMIN' && (
                <div className="adv3-card" style={{ marginBottom: 16 }}>
                  <h3>🛡️ Админ эрх</h3>
                  {globalAdmins.map((adm) => (
                    <div className="adv3-list-item" key={adm.id}>
                      <div>
                        <strong>{adm.display_name || adm.email}</strong>
                        <div className="adv3-sub" style={{ margin: 0 }}>{adm.email || ''}</div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {adm.role === 'SUPER_ADMIN' ? (
                          <span className="adv3-tag is-ok">Ерөнхий админ</span>
                        ) : (
                          <>
                            <select
                              aria-label={`${adm.display_name || adm.email || 'Админ'}-ийн түвшин`}
                              value={adm.role === 'MODERATOR' ? 'MODERATOR' : 'ADMIN'}
                              disabled={saving}
                              onChange={(e) => void handleChangeGlobalAdminRole(adm.id, e.target.value as 'ADMIN' | 'MODERATOR')}
                              style={{ minHeight: 34, padding: '4px 10px', borderRadius: 10, border: '1px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', fontWeight: 700, fontSize: 12.5 }}
                            >
                              <option value="ADMIN">Админ</option>
                              <option value="MODERATOR">Хянагч</option>
                            </select>
                            <button
                              type="button"
                              className="adv3-btn is-danger"
                              disabled={saving}
                              onClick={() => void handleRevokeGlobalAdmin(adm.id)}
                            >
                              <Trash2 size={13} /> Хасах
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                  <form onSubmit={handleGrantGlobalAdmin} style={{ marginTop: 14, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <select
                      value={grantUserId}
                      onChange={(e) => setGrantUserId(e.target.value)}
                      aria-label="Админ эрх олгох хэрэглэгч сонгох"
                      style={{ flex: '1 1 220px', minHeight: 40, padding: '6px 10px', borderRadius: 10, border: '1px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)' }}
                    >
                      <option value="">Хэрэглэгч сонгох…</option>
                      {globalUsers
                        .filter((u) => !globalAdmins.some((a) => a.id === u.id))
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.display_name || u.email} {u.email ? `(${u.email})` : ''}
                          </option>
                        ))}
                    </select>
                    <select
                      value={grantRole}
                      onChange={(e) => setGrantRole(e.target.value as 'ADMIN' | 'MODERATOR')}
                      aria-label="Олгох админ түвшин"
                      style={{ minHeight: 40, padding: '6px 10px', borderRadius: 10, border: '1px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)' }}
                    >
                      <option value="ADMIN">ADMIN (Бүх гэр бүл удирдах)</option>
                      <option value="MODERATOR">MODERATOR (Хянагч)</option>
                    </select>
                    <button type="submit" className="adv3-btn is-primary" disabled={saving || !grantUserId}>
                      <Plus size={14} /> Админ эрх олгох
                    </button>
                  </form>
                </div>
              )}

              {adminIdentity.role === 'SUPER_ADMIN' && (
                <div className="adv3-two-col" style={{ marginBottom: 16 }}>
                  <div className="adv3-card">
                    <h3>👤 Аккаунтууд ({globalUsers.length})</h3>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                      <input
                        type="search"
                        value={userSearch}
                        onChange={(e) => setUserSearch(e.target.value)}
                        placeholder="Нэр эсвэл имэйлээр хайх…"
                        className="adv3-search"
                        style={{ flex: '1 1 180px', minHeight: 36 }}
                      />
                      <select
                        aria-label="Төлөвөөр шүүх"
                        value={userStatusFilter}
                        onChange={(e) => setUserStatusFilter(e.target.value as 'all' | 'active' | 'banned')}
                        style={{ minHeight: 36, padding: '4px 10px', borderRadius: 10, border: '1px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', fontSize: 12.5 }}
                      >
                        <option value="all">Бүгд</option>
                        <option value="active">Идэвхтэй</option>
                        <option value="banned">Хаагдсан</option>
                      </select>
                    </div>
                    <div style={{ maxHeight: 320, overflowY: 'auto' }}>
                      {globalUsers
                        .filter((u) => {
                          if (userStatusFilter === 'active' && !u.is_active) return false;
                          if (userStatusFilter === 'banned' && u.is_active) return false;
                          const q = userSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            (u.display_name || '').toLowerCase().includes(q) ||
                            (u.email || '').toLowerCase().includes(q)
                          );
                        })
                        .map((u) => {
                          const isSuper = globalAdmins.some((a) => a.id === u.id && a.role === 'SUPER_ADMIN');
                          const isSelf = u.id === adminIdentity.id;
                          return (
                            <div className="adv3-list-item" key={u.id} style={{ flexWrap: 'wrap', gap: 8 }}>
                              <div>
                                <strong>{u.display_name || u.email || 'Хэрэглэгч'}</strong>{' '}
                                {!u.is_active && <span className="adv3-tag is-danger">Хаагдсан</span>}
                                <div className="adv3-sub" style={{ margin: 0 }}>{u.email || 'Имэйлгүй'}</div>
                              </div>
                              {!isSuper && !isSelf && (
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                  {u.email && (
                                    <button
                                      type="button"
                                      className="adv3-btn"
                                      disabled={saving}
                                      title="Нууц үг сэргээх линк илгээх"
                                      onClick={() => void handleSendPasswordRecovery(u.id, u.email!)}
                                    >
                                      🔑 Сэргээх
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="adv3-btn"
                                    disabled={saving}
                                    onClick={() => void handleToggleUserBan(u.id, Boolean(u.is_active))}
                                  >
                                    {u.is_active ? '🚫 Хаах' : '✓ Сэргээх'}
                                  </button>
                                  <button
                                    type="button"
                                    className="adv3-btn is-danger"
                                    disabled={saving}
                                    onClick={() => void handleDeleteUserAccount(u.id, u.email || u.display_name || 'Аккаунт')}
                                  >
                                    <Trash2 size={13} /> Устгах
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  </div>

                  <div className="adv3-card">
                    <h3>🌳 Гэр бүлийн орчинууд ({globalFamilies.filter((f) => !f.archived_at).length})</h3>
                    <div style={{ maxHeight: 320, overflowY: 'auto' }}>
                      {globalFamilies.filter((f) => !f.archived_at).map((f) => (
                        <div className="adv3-list-item" key={f.id} style={{ flexWrap: 'wrap', gap: 8 }}>
                          <div>
                            <strong>{f.name}</strong>
                            <div className="adv3-sub" style={{ margin: 0 }}>
                              {f.person_count != null ? `${f.person_count} хүн` : ''}{f.member_count != null ? ` · ${f.member_count} аккаунт` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="adv3-btn is-danger"
                            disabled={saving}
                            onClick={() => void handleDeleteTestFamily(f.id, f.name)}
                          >
                            <Trash2 size={13} /> Устгах
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <div className="adv3-two-col">
                {currentFamily?.role === 'owner' && (
                  <div className="adv3-card">
                    <h3>Нарийвчилсан эрх</h3>
                    {adminGrants.length === 0 ? (
                      <p className="adv3-sub">Бусад гишүүн алга.</p>
                    ) : (
                      adminGrants.map((grantMember) => (
                        <div key={grantMember.user_id} style={{ padding: '10px 0', borderBottom: '1px solid var(--goldl)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                            <strong>{grantMember.display_name}</strong>
                            <span className="adv3-tag">{grantMember.role === 'editor' ? 'Засагч' : 'Гишүүн'}</span>
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 6, marginBottom: 8 }}>
                            {([
                              ['manage_people', 'Хүмүүс удирдах'],
                              ['manage_content', 'Агуулга удирдах'],
                              ['manage_members', 'Гишүүд ба урилга'],
                              ['manage_settings', 'Тохиргоо'],
                              ['manage_trash', 'Хогийн сав'],
                              ['view_audit', 'Үйлдлийн бүртгэл'],
                            ] as const).map(([scope, label]) => (
                              <label key={scope} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={grantMember.scopes.includes(scope)}
                                  onChange={() => handleToggleGrantScope(grantMember.user_id, scope)}
                                />
                                <span>{label}</span>
                              </label>
                            ))}
                          </div>
                          <button
                            type="button"
                            className="adv3-btn is-primary"
                            disabled={grantSavingUserId === grantMember.user_id}
                            onClick={() => void handleSaveMemberGrants(grantMember.user_id, grantMember.scopes)}
                          >
                            {grantSavingUserId === grantMember.user_id ? 'Хадгалж байна…' : 'Эрх хадгалах'}
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
                <div className="adv3-card">
                  <h3>Эрхийн түвшин</h3>
                  <div className="adv3-list-item"><strong>Эзэмшигч</strong><span className="adv3-tag is-ok">Бүрэн эрх</span></div>
                  <div className="adv3-list-item"><strong>Засагч</strong><span className="adv3-tag is-ok">Нэмэх · Засах</span></div>
                  <div className="adv3-list-item"><strong>Гишүүн</strong><span className="adv3-tag">Харах</span></div>
                  <p className="adv3-sub" style={{ marginTop: 12 }}>
                    <strong>{currentFamily?.name}</strong> · Нийт хүн: <strong>{people.length}</strong>
                  </p>
                  {currentFamily?.role === 'owner' && activePeople.length > 0 && (
                    <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--goldl)' }}>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 700, color: 'var(--hd)', marginBottom: 6 }}>
                        👑 Үндсэн эх хүн
                      </label>
                      {tree?.lineage_root_person_id ? (
                        <p className="adv3-sub" style={{ margin: 0, fontSize: 12.5 }}>
                          Хамгийн дээд өвөг дээдсээс автоматаар тооцоологдоно.
                        </p>
                      ) : (
                        <>
                          <select
                            aria-label="1-р үеийн үндсэн эх хүн сонгох"
                            value=""
                            disabled={saving}
                            onChange={(e) => {
                              if (e.target.value) void handleSetRootPerson(e.target.value);
                            }}
                            style={{ width: '100%', minHeight: 40, padding: '6px 10px', borderRadius: 10, border: '1px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', fontWeight: 700 }}
                          >
                            <option value="">Үндсэн эх хүн сонгох…</option>
                            {activePeople.map((p) => (
                              <option key={p.id} value={p.id}>
                                {personName(p)}{p.birth_date ? ` (${p.birth_date.slice(0, 4)})` : ''}
                              </option>
                            ))}
                          </select>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          {/* TAB 6: TEMP ARCHIVE & TRASH */}
          {tab === 'archive' && (
            <>
              <div className="adv3-head">
                <div>
                  <h1>Түр архив ба хогийн сав</h1>
                  <p className="adv3-sub">Устгалгүйгээр түр нуух (зөвхөн энэ хөтөч дээр хадгалагдана) эсвэл сервер дээрх устгасан мэдээллээ сэргээх</p>
                </div>
              </div>
              <MongolianOrnamentBand />

              <div className="hush-seg" style={{ marginBottom: 14 }}>
                <button type="button" className={archiveSubTab === 'temp' ? 'is-on' : ''} onClick={() => setArchiveSubTab('temp')}>
                  📦 Түр архив ({archivedPeople.length})
                </button>
                <button type="button" className={archiveSubTab === 'trash' ? 'is-on' : ''} onClick={() => setArchiveSubTab('trash')}>
                  🗑️ Хогийн сав ({trashItems.length})
                </button>
              </div>

              <div className="adv3-card">
                {archiveSubTab === 'temp' ? (
                  archivedPeople.length === 0 ? (
                    <p className="adv3-sub">Түр архивласан хүн одоогоор алга. «Хүмүүс» хэсгээс 📦 товч дарж түр архивлаж болно.</p>
                  ) : (
                    archivedPeople.map((p) => (
                      <div className="adv3-list-item" key={p.id}>
                        <div>
                          <strong>{personName(p)}</strong>
                          <div className="adv3-sub" style={{ margin: 0 }}>Түр архивлагдсан · Устгагдаагүй</div>
                        </div>
                        <button type="button" className="adv3-btn is-primary" onClick={() => restoreTempArchive(p.id)}>
                          <RotateCcw size={14} /> Буцааж гаргах
                        </button>
                      </div>
                    ))
                  )
                ) : trashItems.length === 0 ? (
                  <p className="adv3-sub">Хогийн сав хоосон байна.</p>
                ) : (
                  trashItems.map((item) => (
                    <div className="adv3-list-item" key={item.id}>
                      <div>
                        <strong>{item.last_name} {item.first_name}</strong>
                        <div className="adv3-sub" style={{ margin: 0 }}>{new Date(item.deleted_at).toLocaleString('mn-MN')}</div>
                      </div>
                      <button type="button" className="adv3-btn is-primary" disabled={saving} onClick={() => void restoreTrashItem(item)}>
                        <RotateCcw size={14} /> Сэргээх
                      </button>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* 10-Second Undo Toast */}
      {toast && (
        <div className="adv3-toast" role="status">
          <span>{toast.message}</span>
          {toast.undo && (
            <button
              type="button"
              onClick={() => {
                const fn = toast.undo;
                setToast(null);
                if (fn) void fn();
              }}
            >
              Буцаах ({toast.secondsLeft}с)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
