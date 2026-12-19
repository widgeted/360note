import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowDownUp,
  Bookmark,
  BookmarkPlus,
  BookOpen,
  Check,
  CheckSquare,
  ChevronDown,
  Columns2,
  Download,
  FilePlus2,
  FolderInput,
  Loader2,
  MoreHorizontal,
  Paperclip,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Replace,
  RotateCcw,
  Search,
  Star,
  StarOff,
  Tag as TagIcon,
  Undo2,
  XCircle,
  Trash2,
  X,
} from 'lucide-react';
import type { BatchReplacePreview, BatchReplaceResult, NoteSummary, SavedView } from '@360note/shared';
import { useAppStore } from '../stores/app';
import { useT } from '../lib/i18n';
import { cn, formatNoteDate, shortcutLabel } from '../lib/utils';
import { ConfirmDialog, Modal } from './Modal';
import { Dropdown, MenuItem } from './Dropdown';
import { toast } from '../stores/toast';
import { api, downloadBlob } from '../lib/api';

const SORT_LABELS: Record<string, string> = {
  updated: '按更新时间',
  created: '按创建时间',
  title: '按标题',
  opened: '按最近打开',
  relevance: '按相关度',
};

const SEARCH_REASON_LABELS: Record<string, string> = {
  title: '标题匹配',
  content: '正文匹配',
  tag: '标签匹配',
  attachment: '附件匹配',
  fulltext: '全文索引',
};

function flattenFolders(folders: ReturnType<typeof useAppStore.getState>['folders']): Array<{ id: string; name: string; depth: number }> {
  const output: Array<{ id: string; name: string; depth: number }> = [];
  function walk(parentId: string | null, depth: number) {
    for (const folder of folders.filter((entry) => entry.parentId === parentId && !entry.trashedAt)) {
      output.push({ id: folder.id, name: folder.name, depth });
      walk(folder.id, depth + 1);
    }
  }
  walk(null, 0);
  return output;
}

export function NoteListPane({ onOpenAsReference, referenceNoteId, splitActive }: { onOpenAsReference?: (noteId: string) => void; referenceNoteId?: string | null; splitActive?: boolean }) {
  const t = useT();
  const navigate = useNavigate();
  const notes = useAppStore((state) => state.notes);
  const vaultWorkspace = useAppStore((state) => state.vaultWorkspace);
  const total = useAppStore((state) => state.total);
  const currentNote = useAppStore((state) => state.note);
  const loading = useAppStore((state) => state.loadingList);
  const listError = useAppStore((state) => state.listError);
  const filter = useAppStore((state) => state.filter);
  const folderId = useAppStore((state) => state.folderId);
  const tagId = useAppStore((state) => state.tagId);
  const folders = useAppStore((state) => state.folders);
  const tags = useAppStore((state) => state.tags);
  const query = useAppStore((state) => state.query);
  const sort = useAppStore((state) => state.sort);
  const setQuery = useAppStore((state) => state.setQuery);
  const setSort = useAppStore((state) => state.setSort);
  const refreshList = useAppStore((state) => state.refreshList);
  const loadMore = useAppStore((state) => state.loadMore);
  const hasMore = useAppStore((state) => state.hasMore);
  const createNote = useAppStore((state) => state.createNote);
  const toggleFavorite = useAppStore((state) => state.toggleFavorite);
  const togglePinned = useAppStore((state) => state.togglePinned);
  const restoreNote = useAppStore((state) => state.restoreNote);
  const deletePermanently = useAppStore((state) => state.deletePermanently);
  const emptyTrash = useAppStore((state) => state.emptyTrash);
  const batchAction = useAppStore((state) => state.batchAction);
  const setMobileSidebar = useAppStore((state) => state.setMobileSidebar);
  const workspaceId = useAppStore((state) => state.workspaceId);
  const views = useAppStore((state) => state.views);
  const activeViewId = useAppStore((state) => state.activeViewId);
  const searchAttachments = useAppStore((state) => state.searchAttachments);
  const searchTookMs = useAppStore((state) => state.searchTookMs);
  const lastReplaceUndo = useAppStore((state) => state.lastReplaceUndo);
  const refreshAll = useAppStore((state) => state.refreshAll);
  const refreshViews = useAppStore((state) => state.refreshViews);
  const saveView = useAppStore((state) => state.saveView);
  const applyView = useAppStore((state) => state.applyView);
  const deleteView = useAppStore((state) => state.deleteView);
  const refreshLatestReplaceUndo = useAppStore((state) => state.refreshLatestReplaceUndo);
  const undoBatchReplace = useAppStore((state) => state.undoBatchReplace);
  const [searchValue, setSearchValue] = useState(query);
  const [creating, setCreating] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<NoteSummary | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [viewName, setViewName] = useState('');
  const [savingView, setSavingView] = useState(false);
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);
  const [batchMoveTarget, setBatchMoveTarget] = useState<string | null>(null);
  const [batchTagMode, setBatchTagMode] = useState<'tag' | 'untag' | null>(null);
  const [batchTagId, setBatchTagId] = useState('');
  const [exportingSelected, setExportingSelected] = useState(false);
  const [batchReplaceOpen, setBatchReplaceOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [includeTitle, setIncludeTitle] = useState(false);
  const [replacePreview, setReplacePreview] = useState<BatchReplacePreview | null>(null);
  const [replacePreviewSignature, setReplacePreviewSignature] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applyingReplace, setApplyingReplace] = useState(false);
  const [replaceResult, setReplaceResult] = useState<BatchReplaceResult | null>(null);
  const [undoingReplace, setUndoingReplace] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    setSearchValue(query);
  }, [query]);

  useEffect(() => {
    function focusSearch() {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
    window.addEventListener('nh:focus-search', focusSearch);
    return () => window.removeEventListener('nh:focus-search', focusSearch);
  }, []);

  useEffect(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    if (searchValue === query) return;
    debounceRef.current = window.setTimeout(() => {
      setQuery(searchValue);
      void refreshList();
    }, 240);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [searchValue, query, setQuery, refreshList]);

  useEffect(() => {
    setSelectedIds(new Set());
    setSelectionMode(false);
  }, [filter, folderId, tagId, query]);

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const folder = folders.find((entry) => entry.id === folderId);
  const tag = tags.find((entry) => entry.id === tagId);

  const heading = query.trim()
    ? t('搜索结果')
    : filter === 'trash'
      ? t('回收站')
      : filter === 'favorites'
        ? t('收藏')
        : filter === 'recent'
          ? t('最近编辑')
          : filter === 'folder'
            ? folder?.name ?? t('文件夹')
            : filter === 'tag'
              ? `#${tag?.name ?? ''}`
              : t('全部笔记');

  async function newNote() {
    setCreating(true);
    try {
      const note = await createNote({
        folderId: filter === 'folder' ? folderId : null,
        tagNames: filter === 'tag' && tag ? [tag.name] : undefined,
      });
      if (note) navigate(`/app/note/${note.id}`);
    } finally {
      setCreating(false);
    }
  }

  async function restoreSelected() {
    if (!selectedIds.size) return;
    if (await batchAction('restore', [...selectedIds])) {
      setSelectedIds(new Set());
      setSelectionMode(false);
    }
  }

  function clearSearch() {
    setSearchValue('');
    setQuery('');
    void refreshList();
    inputRef.current?.focus();
  }

  const activeView = views.find((view) => view.id === activeViewId) ?? null;
  const folderOptions = flattenFolders(folders);
  const selectedCount = selectedIds.size;
  const replaceSignature = `${findText}\u0000${replaceText}\u0000${caseSensitive}\u0000${includeTitle}\u0000${[...selectedIds].sort().join(',')}`;
  const previewValid = Boolean(replacePreview && replacePreviewSignature === replaceSignature);

  function viewDescription(view: SavedView): string {
    const parts: string[] = [];
    if (view.query) parts.push(`“${view.query}”`);
    if (view.filter === 'favorites') parts.push(t('收藏'));
    if (view.filter === 'recent') parts.push(t('最近编辑'));
    if (view.filter === 'folder') parts.push(folders.find((item) => item.id === view.folderId)?.name ?? t('文件夹'));
    if (view.filter === 'tag') parts.push(`#${tags.find((item) => item.id === view.tagId)?.name ?? t('标签')}`);
    if (view.sort === 'created') parts.push(t('按创建时间'));
    if (view.sort === 'title') parts.push(t('按标题'));
    if (view.sort === 'opened') parts.push(t('按最近打开'));
    return parts.join(' · ') || t('全部笔记');
  }

  async function submitSaveView() {
    if (!viewName.trim()) return;
    setSavingView(true);
    const saved = await saveView(viewName);
    setSavingView(false);
    if (saved) {
      setSaveViewOpen(false);
      setViewName('');
    }
  }

  async function submitBatchMove() {
    if (!selectedIds.size) return;
    if (await batchAction('move', [...selectedIds], { folderId: batchMoveTarget })) {
      setBatchMoveOpen(false);
      setSelectedIds(new Set());
      setSelectionMode(false);
    }
  }

  async function submitBatchTag() {
    if (!batchTagMode || !batchTagId || !selectedIds.size) return;
    if (await batchAction(batchTagMode, [...selectedIds], { tagId: batchTagId })) {
      setBatchTagMode(null);
      setSelectedIds(new Set());
      setSelectionMode(false);
    }
  }

  async function exportSelected() {
    if (!selectedIds.size) return;
    setExportingSelected(true);
    try {
      await downloadBlob('/api/notes/export-batch', '360note-selected.zip', {
        method: 'POST',
        body: { ids: [...selectedIds] },
      });
      toast('success', t('所选笔记已导出'));
      setSelectedIds(new Set());
      setSelectionMode(false);
    } catch (error) {
      toast('error', t('导出失败'), (error as Error).message);
    } finally {
      setExportingSelected(false);
    }
  }

  async function loadReplacePreview() {
    if (!workspaceId || !findText || !selectedIds.size) return;
    setPreviewLoading(true);
    setReplaceResult(null);
    const signature = replaceSignature;
    try {
      const response = await api.post<BatchReplacePreview>('/api/notes/batch-replace/preview', {
        workspaceId,
        ids: [...selectedIds],
        find: findText,
        replace: replaceText,
        caseSensitive,
        includeContent: true,
        includeTitle,
      });
      setReplacePreview(response);
      setReplacePreviewSignature(signature);
      if (response.totalNotes === 0) toast('info', t('没有找到要替换的内容'));
    } catch (error) {
      toast('error', t('预览失败'), (error as Error).message);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function applyReplace() {
    if (!workspaceId || !previewValid || !replacePreview || !selectedIds.size) return;
    setApplyingReplace(true);
    try {
      const versions: Record<string, number> = {};
      for (const item of replacePreview.items) versions[item.noteId] = item.version;
      const response = await api.post<BatchReplaceResult>('/api/notes/batch-replace', {
        workspaceId,
        ids: [...selectedIds],
        find: findText,
        replace: replaceText,
        caseSensitive,
        includeContent: true,
        includeTitle,
        versions,
      });
      setReplaceResult(response);
      if (response.applied.length) {
        await refreshAll();
        await refreshLatestReplaceUndo();
        toast('success', t('已替换 {n} 篇笔记中的 {m} 处内容', { n: response.applied.length, m: response.totalMatches }));
      } else {
        toast('warning', t('没有笔记被替换'), response.skipped[0]?.reason);
      }
    } catch (error) {
      toast('error', t('替换失败'), (error as Error).message);
    } finally {
      setApplyingReplace(false);
    }
  }

  async function undoCurrentReplace() {
    if (!replaceResult?.undoId) return;
    setUndoingReplace(true);
    const ok = await undoBatchReplace(replaceResult.undoId);
    setUndoingReplace(false);
    if (ok) {
      setBatchReplaceOpen(false);
      setReplaceResult(null);
      setReplacePreview(null);
      setSelectedIds(new Set());
      setSelectionMode(false);
    }
  }

  async function undoLastReplace() {
    if (!lastReplaceUndo) return;
    await undoBatchReplace(lastReplaceUndo.id);
  }
  const pinned = notes.filter((note) => note.isPinned);
  const normal = notes.filter((note) => !note.isPinned);

  return (
    <section className="list-pane">
      <div className="list-top">
        <div className="list-search-row">
          <button
            type="button"
            className="icon-btn icon-btn-sm mobile-menu-btn"
            onClick={() => setMobileSidebar(true)}
            aria-label={t('打开导航')}
            title={t('打开导航')}
          >
            <PanelLeftOpen size={16} />
          </button>
          <div className="search-trigger" style={{ padding: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, flex: 1, minWidth: 0, padding: '0 10px' }}>
              <Search size={14} style={{ flex: 'none' }} />
              <input
                ref={inputRef}
                className="note-search-input"
                value={vaultWorkspace ? '' : searchValue}
                disabled={vaultWorkspace}
                onChange={(event) => setSearchValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    clearSearch();
                    inputRef.current?.blur();
                  }
                  if (event.key === 'Enter') {
                    setQuery(searchValue);
                    void refreshList();
                  }
                }}
                placeholder={vaultWorkspace ? t('加密空间内搜索已关闭') : t('搜索笔记、标签或附件')}
                aria-label={t('搜索')}
                title={vaultWorkspace ? t('加密空间内容以密码派生密钥加密，服务器不建立搜索索引') : undefined}
                style={{
                  border: 0,
                  outline: 'none',
                  background: 'transparent',
                  flex: 1,
                  minWidth: 0,
                  color: 'var(--text)',
                }}
              />
              {!vaultWorkspace && searchValue ? (
                <button type="button" className="icon-btn icon-btn-sm" onClick={clearSearch} aria-label={t('清除搜索')} style={{ width: 20, height: 20 }}>
                  <X size={12} />
                </button>
              ) : !vaultWorkspace ? (
                <kbd>{shortcutLabel('Mod+K')}</kbd>
              ) : null}
            </div>
          </div>
          <button type="button" className="new-note-btn" onClick={newNote} disabled={creating} title={t('新建笔记')} aria-label={t('新建笔记')}>
            {creating ? <span className="spinner" style={{ width: 15, height: 15 }} /> : <FilePlus2 size={16} />}
          </button>
        </div>

        <div className="list-heading">
          <h1>
            {heading}
            <span className="list-count">{loading ? '…' : total}</span>
          </h1>
          <div className="list-actions">
            {!vaultWorkspace && (
              <>
                <Dropdown
                  trigger={
                    <button type="button" className={cn('icon-btn icon-btn-sm', activeView && 'active')} title={t('搜索视图')} aria-label={t('搜索视图')}>
                      <Bookmark size={14} />
                    </button>
                  }
                >
                  {(close) => (
                    <>
                      <div className="menu-label">{t('已保存视图')}</div>
                      {views.length === 0 ? (
                        <div className="menu-empty">{t('还没有保存视图')}</div>
                      ) : (
                        views.map((view) => (
                          <MenuItem
                            key={view.id}
                            detail={activeViewId === view.id ? '✓' : undefined}
                            onClick={() => {
                              close();
                              if (debounceRef.current) window.clearTimeout(debounceRef.current);
                              setSearchValue(view.query);
                              void applyView(view);
                            }}
                          >
                            {view.name}
                          </MenuItem>
                        ))
                      )}
                      <div className="menu-separator" />
                      <MenuItem
                        icon={<BookmarkPlus size={14} />}
                        onClick={() => {
                          close();
                          setViewName(query.trim() || heading);
                          setSaveViewOpen(true);
                        }}
                      >
                        {t('保存当前搜索/筛选')}
                      </MenuItem>
                      {activeView && (
                        <MenuItem
                          danger
                          icon={<Trash2 size={14} />}
                          onClick={() => {
                            close();
                            void deleteView(activeView.id);
                          }}
                        >
                          {t('删除视图“{name}”', { name: activeView.name })}
                        </MenuItem>
                      )}
                    </>
                  )}
                </Dropdown>
              </>
            )}
            {notes.length > 0 && (
              <button
                type="button"
                className={cn('icon-btn icon-btn-sm', selectionMode && 'active')}
                onClick={() => { setSelectionMode((value) => !value); setSelectedIds(new Set()); }}
                title={selectionMode ? t('取消选择') : t('批量选择')}
                aria-label={selectionMode ? t('取消选择') : t('批量选择')}
              >
                <CheckSquare size={14} />
              </button>
            )}
            {filter === 'trash' && notes.length > 0 && (
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => setConfirmEmpty(true)} title={t('清空回收站')} aria-label={t('清空回收站')}>
                <Trash2 size={14} />
              </button>
            )}
            <Dropdown
              trigger={
                <button type="button" className="icon-btn icon-btn-sm" title={t('排序')} aria-label={t('排序')}>
                  <ArrowDownUp size={14} />
                </button>
              }
            >
              {(close) => (
                <>
                  <div className="menu-label">{t('排序')}</div>
                  {Object.entries(SORT_LABELS).map(([value, label]) => (
                    <MenuItem
                      key={value}
                      detail={sort === value ? '✓' : undefined}
                      onClick={() => {
                        close();
                        setSort(value as typeof sort);
                      }}
                    >
                      {t(label)}
                    </MenuItem>
                  ))}
                </>
              )}
            </Dropdown>
          </div>
        </div>
      </div>

      {(activeView || lastReplaceUndo || (query.trim() && searchTookMs !== null)) && (
        <div className="list-context-bar">
          {activeView && (
            <span className="list-context-item">
              <Bookmark size={12} /> {t('视图：{name}', { name: activeView.name })}
              <button
                type="button"
                className="link-btn"
                onClick={() => { void deleteView(activeView.id); }}
              >
                {t('删除')}
              </button>
            </span>
          )}
          {query.trim() && searchTookMs !== null && (
            <span className="list-context-item">{t('找到 {n} 条结果 · {ms} ms', { n: total, ms: searchTookMs })}</span>
          )}
          {lastReplaceUndo && (
            <span className="list-context-item list-undo-item">
              <Undo2 size={12} />
              {t('上次批量替换：{n} 篇 · {m} 处', {
                n: Number(lastReplaceUndo.summary.applied ?? 0),
                m: Number(lastReplaceUndo.summary.matches ?? 0),
              })}
              <button type="button" className="link-btn" onClick={() => void undoLastReplace()}>
                {t('撤销替换')}
              </button>
            </span>
          )}
        </div>
      )}

      {selectionMode && (
        <div className="selection-bar">
          <span className="selection-count">{selectedIds.size ? t('已选择 {n} 项', { n: selectedIds.size }) : t('批量操作')}</span>
          <div style={{ flex: 1 }} />
          {filter !== 'trash' && (
            <Dropdown
              trigger={
                <button type="button" className="btn btn-secondary btn-sm" disabled={!selectedIds.size}>
                  {t('批量操作')} <ChevronDown size={12} />
                </button>
              }
            >
              {(close) => (
                <>
                  <MenuItem
                    icon={<FolderInput size={14} />}
                    disabled={!selectedIds.size}
                    onClick={() => { close(); setBatchMoveTarget(null); setBatchMoveOpen(true); }}
                  >
                    {t('移动到文件夹')}
                  </MenuItem>
                  <MenuItem
                    icon={<TagIcon size={14} />}
                    disabled={!selectedIds.size || tags.length === 0}
                    onClick={() => { close(); setBatchTagId(tags[0]?.id ?? ''); setBatchTagMode('tag'); }}
                  >
                    {t('添加标签')}
                  </MenuItem>
                  <MenuItem
                    icon={<TagIcon size={14} />}
                    disabled={!selectedIds.size || tags.length === 0}
                    onClick={() => { close(); setBatchTagId(tags[0]?.id ?? ''); setBatchTagMode('untag'); }}
                  >
                    {t('移除标签')}
                  </MenuItem>
                  <MenuItem
                    icon={<Replace size={14} />}
                    disabled={!selectedIds.size}
                    onClick={() => {
                      close();
                      setFindText('');
                      setReplaceText('');
                      setCaseSensitive(false);
                      setIncludeTitle(false);
                      setReplacePreview(null);
                      setReplaceResult(null);
                      setBatchReplaceOpen(true);
                    }}
                  >
                    {t('查找并替换')}
                  </MenuItem>
                  <MenuItem
                    icon={<Download size={14} />}
                    disabled={!selectedIds.size || exportingSelected}
                    onClick={() => { close(); void exportSelected(); }}
                  >
                    {exportingSelected ? t('正在导出…') : t('导出所选（Markdown + 附件）')}
                  </MenuItem>
                </>
              )}
            </Dropdown>
          )}
          {filter === 'trash' ? (
            <button type="button" className="btn btn-secondary btn-sm" disabled={!selectedIds.size} onClick={() => void restoreSelected()}>
              <RotateCcw size={12} /> {t('恢复所选')}
            </button>
          ) : (
            <button type="button" className="btn btn-secondary btn-sm" disabled={!selectedIds.size} onClick={() => void batchAction('trash', [...selectedIds]).then((ok) => { if (ok) { setSelectedIds(new Set()); setSelectionMode(false); } })}>
              <Trash2 size={12} /> {t('删除所选')}
            </button>
          )}
          {filter === 'trash' && (
            <button type="button" className="btn btn-danger-ghost btn-sm" disabled={!selectedIds.size} onClick={() => setBatchDeleteOpen(true)}>
              <Trash2 size={12} /> {t('永久删除')}
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setSelectedIds(new Set()); setSelectionMode(false); }}>
            <XCircle size={12} /> {t('取消选择')}
          </button>
        </div>
      )}

      {query.trim() && searchAttachments.length > 0 && (
        <div className="search-attachments">
          <div className="note-list-group-label">{t('匹配的附件')}</div>
          {searchAttachments.slice(0, 6).map((attachment) => (
            <button
              key={attachment.id}
              type="button"
              className="search-attachment-row"
              onClick={() => navigate(`/app/note/${attachment.noteId}`)}
            >
              <Paperclip size={13} />
              <span className="search-attachment-name">{attachment.filename}</span>
              <span className="search-attachment-note">{attachment.noteTitle || t('未命名笔记')}</span>
            </button>
          ))}
        </div>
      )}

      <div className="list-body app-scroll">
        {loading && notes.length === 0 && <ListSkeleton />}

        {!loading && listError && notes.length === 0 && (
          <div className="list-empty">
            <div className="list-empty-icon"><AlertCircle size={17} /></div>
            <div className="list-empty-title">{t('笔记列表加载失败')}</div>
            <div className="list-empty-text">{t('请检查网络或稍后重试。你的本地草稿不会丢失。')}</div>
            <div className="list-empty-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refreshList()}>
                <RotateCcw size={13} /> {t('重试')}
              </button>
            </div>
          </div>
        )}

        {!loading && !listError && notes.length === 0 && (
          <div className="list-empty">
            <div className="list-empty-icon">
              {query ? <Search size={17} /> : filter === 'trash' ? <Trash2 size={17} /> : <FilePlus2 size={17} />}
            </div>
            <div className="list-empty-title">
              {query
                ? t('没有匹配的笔记')
                : filter === 'trash'
                  ? t('回收站是空的')
                  : filter === 'favorites'
                    ? t('还没有收藏')
                    : filter === 'folder'
                      ? t('此文件夹还没有笔记')
                      : t('暂无笔记')}
            </div>
            <div className="list-empty-text">
              {query
                ? t('试试标题、正文、标签或附件名中的另一个关键词。')
                : filter === 'trash'
                  ? t('已删除的笔记会保留 30 天')
                  : filter === 'favorites'
                    ? t('点击笔记右侧的星标即可收藏。')
                    : t('从这里开始记录第一个想法')}
            </div>
            {filter !== 'trash' && (
              <div className="list-empty-actions">
                {query && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSearchValue('');
                      setQuery('');
                      void refreshList();
                    }}
                  >
                    <X size={13} /> {t('清除搜索')}
                  </button>
                )}
                <button type="button" className="btn btn-primary btn-sm" onClick={newNote}>
                  <FilePlus2 size={13} /> {t('新建笔记')}
                </button>
              </div>
            )}
          </div>
        )}

        {pinned.length > 0 && <div className="note-list-group-label">{t('置顶')}</div>}
        {pinned.map((note) => (
          <NoteItem
            key={note.id}
            note={note}
            trash={filter === 'trash'}
            selectionMode={selectionMode}
            selected={selectedIds.has(note.id)}
            active={currentNote?.id === note.id}
            reference={referenceNoteId === note.id}
            showState={splitActive}
            onToggleSelect={() => toggleSelected(note.id)}
            onOpen={() => navigate(`/app/note/${note.id}`)}
            onOpenAsReference={onOpenAsReference}
            onFavorite={() => void toggleFavorite(note.id)}
            onPin={() => void togglePinned(note.id)}
            onRestore={() => void restoreNote(note.id).then(() => undefined)}
            onDelete={() => setDeleteTarget(note)}
          />
        ))}
        {pinned.length > 0 && normal.length > 0 && <div className="note-list-group-label">{t('其他笔记')}</div>}
        {normal.map((note) => (
          <NoteItem
            key={note.id}
            note={note}
            trash={filter === 'trash'}
            selectionMode={selectionMode}
            selected={selectedIds.has(note.id)}
            active={currentNote?.id === note.id}
            reference={referenceNoteId === note.id}
            showState={splitActive}
            onToggleSelect={() => toggleSelected(note.id)}
            onOpen={() => navigate(`/app/note/${note.id}`)}
            onOpenAsReference={onOpenAsReference}
            onFavorite={() => void toggleFavorite(note.id)}
            onPin={() => void togglePinned(note.id)}
            onRestore={() => void restoreNote(note.id).then(() => undefined)}
            onDelete={() => setDeleteTarget(note)}
          />
        ))}

        {notes.length > 0 && (
          <div className="list-end">
            {hasMore ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadMore()} disabled={loading}>
                {loading ? <span className="spinner" /> : null}
                {t('加载更多')} · {notes.length}/{total}
              </button>
            ) : (
              t('共 {n} 篇笔记', { n: total })
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmEmpty}
        onClose={() => setConfirmEmpty(false)}
        onConfirm={async () => {
          if (await emptyTrash()) {
            setConfirmEmpty(false);
            toast('success', t('回收站已清空'));
          }
        }}
        title={t('确定清空回收站吗？')}
        description={t('回收站中的所有笔记将被永久删除。')}
        confirmLabel={t('清空回收站')}
        danger
      />

      <ConfirmDialog
        open={batchDeleteOpen}
        onClose={() => setBatchDeleteOpen(false)}
        onConfirm={async () => {
          if (await batchAction('delete', [...selectedIds])) {
            setSelectedIds(new Set());
            setSelectionMode(false);
            setBatchDeleteOpen(false);
          }
        }}
        title={t('永久删除所选笔记？')}
        description={t('此操作无法撤销，附件也会被删除。')}
        confirmLabel={t('永久删除')}
        danger
      >
        <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('已选择 {n} 项', { n: selectedIds.size })}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          if (await deletePermanently(deleteTarget.id)) setDeleteTarget(null);
        }}
        title={t('确定要永久删除吗？')}
        description={t('此操作无法撤销，附件也会被删除。')}
        confirmLabel={t('永久删除')}
        danger
      >
        <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{deleteTarget?.title}</p>
      </ConfirmDialog>

      <Modal
        open={saveViewOpen}
        onClose={() => { if (!savingView) setSaveViewOpen(false); }}
        closeOnOverlay={!savingView}
        title={t('保存当前搜索/筛选为视图')}
        description={t('视图只保存在当前空间和你自己的账户下，之后可一键恢复这组搜索、筛选与排序条件。')}
        size="sm"
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSaveViewOpen(false)} disabled={savingView}>{t('取消')}</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void submitSaveView()} disabled={savingView || !viewName.trim()}>
              {savingView ? <span className="spinner" /> : <BookmarkPlus size={13} />} {t('保存视图')}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="save-view-name">{t('视图名称')}</label>
          <input
            id="save-view-name"
            className="input"
            value={viewName}
            onChange={(event) => setViewName(event.target.value)}
            maxLength={80}
            placeholder={t('例如：项目待办、最近资料')}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void submitSaveView(); } }}
          />
          <span className="field-hint">
            {t('当前条件：{summary}', {
              summary: [
                filter === 'all' ? t('全部笔记') : filter === 'favorites' ? t('收藏') : filter === 'recent' ? t('最近编辑') : filter === 'folder' ? (folder?.name ?? t('文件夹')) : filter === 'tag' ? `#${tag?.name ?? ''}` : t('回收站'),
                query.trim() ? `“${query.trim()}”` : '',
                SORT_LABELS[sort] ? t(SORT_LABELS[sort]) : '',
              ].filter(Boolean).join(' · '),
            })}
          </span>
        </div>
      </Modal>

      <Modal
        open={batchMoveOpen}
        onClose={() => setBatchMoveOpen(false)}
        title={t('批量移动到文件夹')}
        description={t('将把选中的 {n} 篇笔记移动到目标文件夹，不会修改正文。', { n: selectedCount })}
        size="sm"
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setBatchMoveOpen(false)}>{t('取消')}</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void submitBatchMove()} disabled={!selectedCount}>
              {t('移动所选')}
            </button>
          </>
        }
      >
        <div style={{ maxHeight: 330, overflowY: 'auto' }}>
          <button
            type="button"
            className={`backlink-item ${batchMoveTarget === null ? 'active' : ''}`}
            onClick={() => setBatchMoveTarget(null)}
            style={batchMoveTarget === null ? { background: 'var(--blue-faint)', borderColor: 'var(--blue)' } : undefined}
          >
            <div className="backlink-title">{t('根目录')}</div>
          </button>
          {folderOptions.map((item) => (
            <button
              key={item.id}
              type="button"
              className="backlink-item"
              onClick={() => setBatchMoveTarget(item.id)}
              style={{
                paddingLeft: 10 + item.depth * 16,
                ...(batchMoveTarget === item.id ? { background: 'var(--blue-faint)', borderColor: 'var(--blue)' } : {}),
              }}
            >
              <div className="backlink-title">{item.name}</div>
            </button>
          ))}
        </div>
      </Modal>

      <Modal
        open={batchTagMode !== null}
        onClose={() => setBatchTagMode(null)}
        title={batchTagMode === 'untag' ? t('批量移除标签') : t('批量添加标签')}
        description={batchTagMode === 'untag'
          ? t('将从选中的 {n} 篇笔记中移除该标签，不会删除笔记或标签本身。', { n: selectedCount })
          : t('将为选中的 {n} 篇笔记添加该标签，不会修改正文或覆盖已有标签。', { n: selectedCount })}
        size="sm"
        footer={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setBatchTagMode(null)}>{t('取消')}</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void submitBatchTag()} disabled={!batchTagId || !selectedCount}>
              {batchTagMode === 'untag' ? t('移除所选') : t('添加所选')}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="batch-tag-select">{t('选择标签')}</label>
          <select id="batch-tag-select" className="select" value={batchTagId} onChange={(event) => setBatchTagId(event.target.value)}>
            {tags.map((entry) => (
              <option key={entry.id} value={entry.id}>#{entry.name}</option>
            ))}
          </select>
          <span className="field-hint">{t('也可以在单篇笔记中继续调整标签。')}</span>
        </div>
      </Modal>

      <Modal
        open={batchReplaceOpen}
        onClose={() => {
          if (previewLoading || applyingReplace || undoingReplace) return;
          setBatchReplaceOpen(false);
          if (replaceResult?.applied.length) {
            setSelectedIds(new Set());
            setSelectionMode(false);
          }
          setReplaceResult(null);
        }}
        closeOnOverlay={!previewLoading && !applyingReplace && !undoingReplace}
        title={t('批量查找并替换')}
        description={t('仅作用于当前选中的 {n} 篇笔记；应用前先预览，应用后 24 小时内可撤销。', { n: selectedCount })}
        size="lg"
        footer={
          replaceResult ? (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setBatchReplaceOpen(false);
                  if (replaceResult.applied.length) {
                    setSelectedIds(new Set());
                    setSelectionMode(false);
                  }
                  setReplaceResult(null);
                }}
                disabled={undoingReplace}
              >
                {t('完成')}
              </button>
              {replaceResult.undoId && (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void undoCurrentReplace()} disabled={undoingReplace}>
                  {undoingReplace ? <span className="spinner" /> : <Undo2 size={13} />} {t('撤销本次替换')}
                </button>
              )}
            </>
          ) : (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setBatchReplaceOpen(false)} disabled={previewLoading || applyingReplace}>
                {t('取消')}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadReplacePreview()} disabled={previewLoading || applyingReplace || !findText || !selectedCount}>
                {previewLoading ? <span className="spinner" /> : <Search size={13} />} {t('预览替换')}
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void applyReplace()} disabled={applyingReplace || previewLoading || !previewValid || !replacePreview || replacePreview.totalNotes === 0}>
                {applyingReplace ? <span className="spinner" /> : <Replace size={13} />} {t('应用替换')}
              </button>
            </>
          )
        }
      >
        {replaceResult ? (
          <div className="batch-replace-result">
            <div className="banner banner-info">
              <Check size={15} />
              <div>
                {t('已替换 {n} 篇笔记中的 {m} 处内容。', { n: replaceResult.applied.length, m: replaceResult.totalMatches })}
                {replaceResult.undoId ? t(' 可在 24 小时内撤销（如果笔记之后又被编辑，撤销会提示冲突而不会覆盖新内容）。') : ''}
              </div>
            </div>
            {replaceResult.applied.length > 0 && (
              <ul className="batch-replace-list">
                {replaceResult.applied.slice(0, 12).map((item) => (
                  <li key={item.noteId}>{item.title || t('未命名笔记')} · v{item.version} · {t('{n} 处', { n: item.matches })}</li>
                ))}
              </ul>
            )}
            {replaceResult.skipped.length > 0 && (
              <div className="setting-note" style={{ marginTop: 10 }}>
                {t('跳过 {n} 篇：{reasons}', {
                  n: replaceResult.skipped.length,
                  reasons: replaceResult.skipped.slice(0, 5).map((item) => `${item.title ?? item.noteId.slice(0, 8)}（${item.reason}）`).join('；'),
                })}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="field">
              <label htmlFor="batch-find">{t('查找文本')}</label>
              <input id="batch-find" className="input" value={findText} onChange={(event) => setFindText(event.target.value)} maxLength={200} placeholder={t('要查找的原文（按字面匹配）')} />
            </div>
            <div className="field" style={{ marginTop: 10 }}>
              <label htmlFor="batch-replace-with">{t('替换为')}</label>
              <input id="batch-replace-with" className="input" value={replaceText} onChange={(event) => setReplaceText(event.target.value)} maxLength={500} placeholder={t('留空表示删除匹配文本')} />
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, marginTop: 12 }}>
              <label className="checkbox-row">
                <input type="checkbox" checked={caseSensitive} onChange={(event) => setCaseSensitive(event.target.checked)} />
                <span>{t('区分大小写')}</span>
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={includeTitle} onChange={(event) => setIncludeTitle(event.target.checked)} />
                <span>{t('同时替换笔记标题')}</span>
              </label>
            </div>
            <p className="setting-note" style={{ marginTop: 8 }}>
              {t('正文替换按原始 Markdown 文本进行；每次替换会在笔记历史中生成一个新版本，不会改写未选中的笔记。')}
            </p>
            {replacePreview && previewValid && (
              <div className="batch-replace-preview">
                <div className="settings-section-head" style={{ marginTop: 16 }}>
                  <span className="settings-section-title">{t('替换预览')}</span>
                  <span className="settings-section-desc">{t('将在 {n} 篇笔记中替换 {m} 处', { n: replacePreview.totalNotes, m: replacePreview.totalMatches })}</span>
                </div>
                {replacePreview.items.length === 0 ? (
                  <div className="context-empty">{t('没有匹配的正文或标题。')}</div>
                ) : (
                  <div className="batch-replace-preview-list">
                    {replacePreview.items.slice(0, 30).map((item) => (
                      <div className="batch-replace-item" key={item.noteId}>
                        <div className="batch-replace-item-head">
                          <strong>{item.title || t('未命名笔记')}</strong>
                          <span className="setting-note">
                            {t('{n} 处', { n: item.total })}
                            {item.titleCount > 0 ? ` · ${t('标题 {n}', { n: item.titleCount })}` : ''}
                            {item.contentCount > 0 ? ` · ${t('正文 {n}', { n: item.contentCount })}` : ''}
                          </span>
                        </div>
                        <div className="batch-replace-diff">
                          <div className="batch-replace-before">{item.before}</div>
                          <div className="batch-replace-after">{item.after}</div>
                        </div>
                      </div>
                    ))}
                    {replacePreview.items.length > 30 && (
                      <div className="setting-note">{t('仅显示前 30 篇，应用时会处理全部 {n} 篇。', { n: replacePreview.items.length })}</div>
                    )}
                  </div>
                )}
                {replacePreview.skipped.length > 0 && (
                  <div className="setting-note" style={{ marginTop: 8 }}>
                    {t('跳过 {n} 篇：{reasons}', {
                      n: replacePreview.skipped.length,
                      reasons: replacePreview.skipped.slice(0, 5).map((item) => item.reason).join('；'),
                    })}
                  </div>
                )}
              </div>
            )}
            {replacePreview && !previewValid && (
              <div className="banner banner-warning" style={{ marginTop: 14 }}>
                <AlertCircle size={15} />
                <div>{t('查找条件或所选笔记已变化，请重新预览后再应用。')}</div>
              </div>
            )}
          </>
        )}
      </Modal>
    </section>
  );
}

function NoteItem({
  note,
  trash,
  selectionMode,
  selected,
  active,
  reference,
  showState,
  onToggleSelect,
  onOpen,
  onFavorite,
  onPin,
  onRestore,
  onDelete,
  onOpenAsReference,
}: {
  note: NoteSummary;
  trash: boolean;
  selectionMode: boolean;
  selected: boolean;
  active: boolean;
  reference?: boolean;
  showState?: boolean;
  onToggleSelect: () => void;
  onOpen: () => void;
  onFavorite: () => void;
  onPin: () => void;
  onRestore: () => void;
  onDelete: () => void;
  onOpenAsReference?: (noteId: string) => void;
}) {
  const t = useT();
  return (
    <div
      className={cn('note-item', selected && 'selected', active && 'active', showState && (active || reference) && 'has-state')}
      role="button"
      tabIndex={0}
      onClick={selectionMode ? onToggleSelect : onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (selectionMode) onToggleSelect();
          else onOpen();
        }
      }}
    >
      {showState && reference && (
        <span className="note-item-state is-reference" title={t('参考')} aria-label={t('参考')}>
          <BookOpen size={12} />
        </span>
      )}
      {showState && active && (
        <span className="note-item-state is-editing" title={t('当前编辑')} aria-label={t('当前编辑')}>
          <Pencil size={12} />
        </span>
      )}
      <div className="note-item-top">
        {selectionMode && (
          <span className={cn('note-check', selected && 'checked')} aria-hidden="true">
            {selected && <Check size={11} />}
          </span>
        )}
        {note.isPinned && <Pin size={11} className="note-item-pin" />}
        {note.isFavorite && !note.isPinned && <Star size={11} className="note-item-star" />}
        <div className="note-item-title">{note.title || t('未命名笔记')}</div>
      </div>
      {(note.snippet || note.excerpt) && <div className="note-item-excerpt">{note.snippet || note.excerpt}</div>}
      {note.matchReasons && note.matchReasons.length > 0 && (
        <div className="note-item-match">
          {note.matchReasons.slice(0, 4).map((reason) => (
            <span className="mini-tag match-tag" key={reason}>{t(SEARCH_REASON_LABELS[reason] ?? reason)}</span>
          ))}
          {note.matchedAttachments && note.matchedAttachments.length > 0 && (
            <span className="note-item-attachment-match" title={note.matchedAttachments.join(', ')}>
              {note.matchedAttachments.join(' · ')}
            </span>
          )}
        </div>
      )}
      <div className="note-item-meta">
        <span className="note-item-date">{formatNoteDate(note.updatedAt)}</span>
        {note.tags.length > 0 && (
          <>
            <span className="dot" />
            <div className="note-item-tags">
              {note.tags.slice(0, 2).map((tag) => (
                <span className="mini-tag" key={tag.id}>#{tag.name}</span>
              ))}
              {note.tags.length > 2 && <span className="mini-tag">+{note.tags.length - 2}</span>}
            </div>
          </>
        )}
      </div>
      {!selectionMode && <div className="note-item-quick-actions" onClick={(event) => event.stopPropagation()}>
        {trash ? (
          <>
            <button type="button" className="quick-icon-btn" onClick={onRestore} title={t('恢复')} aria-label={t('恢复')}>
              <RotateCcw size={13} />
            </button>
            <button type="button" className="quick-icon-btn" onClick={onDelete} title={t('永久删除')} aria-label={t('永久删除')}>
              <Trash2 size={13} />
            </button>
          </>
        ) : (
          <>
            {onOpenAsReference && !active && !reference && (
              <button
                type="button"
                className="quick-icon-btn"
                onClick={() => onOpenAsReference(note.id)}
                title={t('作为参考打开')}
                aria-label={t('作为参考打开')}
              >
                <Columns2 size={13} />
              </button>
            )}
            <button type="button" className="quick-icon-btn" onClick={onFavorite} title={note.isFavorite ? t('取消收藏') : t('收藏')} aria-label={note.isFavorite ? t('取消收藏') : t('收藏')}>
              {note.isFavorite ? <StarOff size={13} /> : <Star size={13} />}
            </button>
            <button type="button" className="quick-icon-btn" onClick={onPin} title={note.isPinned ? t('取消置顶') : t('置顶')} aria-label={note.isPinned ? t('取消置顶') : t('置顶')}>
              {note.isPinned ? <PinOff size={13} /> : <Pin size={13} />}
            </button>
          </>
        )}
      </div>}
    </div>
  );
}

function ListSkeleton() {
  return (
    <div aria-hidden="true">
      {Array.from({ length: 7 }).map((_, index) => (
        <div className="note-item-skeleton" key={index}>
          <div className="skeleton-line" style={{ width: `${55 + ((index * 13) % 30)}%`, marginBottom: 8 }} />
          <div className="skeleton-line" style={{ width: '92%', marginBottom: 5, height: 7 }} />
          <div className="skeleton-line" style={{ width: '65%', height: 7 }} />
        </div>
      ))}
    </div>
  );
}
