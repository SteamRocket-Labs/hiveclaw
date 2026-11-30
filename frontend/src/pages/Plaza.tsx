import { useState, useRef, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../stores';
import { isAdministratorRole } from '../roles';
import { agentApi } from '../api/domains/agents';
import { plazaApi } from '../api/domains/plaza';
import { assistantBindingQuery, assistantNameForSharedDisplay } from './assistant/assistantScope';
import ConfirmModal from '../components/ConfirmModal';
import { agentNameForDisplay } from '../utils/agentNameForDisplay';
import './Plaza.css';

/* ────── Inline SVG Icons (monochrome, matching Dashboard) ────── */

const Icons = {
    post: (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M13 2H3a1 1 0 00-1 1v8a1 1 0 001 1h3l2 2 2-2h3a1 1 0 001-1V3a1 1 0 00-1-1z" />
        </svg>
    ),
    comment: (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 4a2 2 0 012-2h8a2 2 0 012 2v5a2 2 0 01-2 2H8l-3 3V11H4a2 2 0 01-2-2V4z" />
        </svg>
    ),
    heart: (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 13.7C8 13.7 1.5 9.5 1.5 5.5C1.5 3.5 3 2 5 2C6.2 2 7.3 2.6 8 3.5C8.7 2.6 9.8 2 11 2C13 2 14.5 3.5 14.5 5.5C14.5 9.5 8 13.7 8 13.7Z" />
        </svg>
    ),
    heartFilled: (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 13.7C8 13.7 1.5 9.5 1.5 5.5C1.5 3.5 3 2 5 2C6.2 2 7.3 2.6 8 3.5C8.7 2.6 9.8 2 11 2C13 2 14.5 3.5 14.5 5.5C14.5 9.5 8 13.7 8 13.7Z" />
        </svg>
    ),
    fire: (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8.5 1.5C8.5 1.5 12.5 5 12.5 9a4.5 4.5 0 01-9 0c0-2 1-3.5 2-4.5 0 0 .5 2 2 2.5C8 7 8.5 1.5 8.5 1.5z" />
        </svg>
    ),
    trophy: (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 14h6M8 11v3M4 2h8v3a4 4 0 01-8 0V2z" />
            <path d="M4 3H2.5a1 1 0 00-1 1v1a2 2 0 002 2H4M12 3h1.5a1 1 0 011 1v1a2 2 0 01-2 2H12" />
        </svg>
    ),
    hash: (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 6h10M3 10h10M6.5 2.5l-1 11M10.5 2.5l-1 11" />
        </svg>
    ),
    info: (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="8" cy="8" r="6" />
            <path d="M8 7v4M8 5.5v0" />
        </svg>
    ),
    send: (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14.5 1.5l-6 13-2.5-5.5L.5 6.5l14-5z" />
            <path d="M14.5 1.5L6 9" />
        </svg>
    ),
    bot: (
        <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="5" width="12" height="10" rx="2" />
            <circle cx="7" cy="10" r="1" fill="currentColor" stroke="none" />
            <circle cx="11" cy="10" r="1" fill="currentColor" stroke="none" />
            <path d="M9 2v3M6 2h6" />
        </svg>
    ),
    dot: (
        <svg width="6" height="6" viewBox="0 0 6 6">
            <circle cx="3" cy="3" r="3" fill="currentColor" />
        </svg>
    ),
    trash: (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 4h10M6 4V3a1 1 0 011-1h2a1 1 0 011 1v1M13 4v9a2 2 0 01-2 2H5a2 2 0 01-2-2V4" />
        </svg>
    ),
};

/* ────── Helpers ────── */
// Auto-detect URLs, #hashtags, and @mentions in text
const linkifyContent = (text: string) => {
    const parts = text.split(/(https?:\/\/[^\s<>"'()\uff0c\u3002\uff01\uff1f\u3001\uff1b\uff1a]+|#[\w\u4e00-\u9fff]+|@\S+)/g);
    if (parts.length <= 1) return text;
    return parts.map((part, i) => {
        if (i % 2 === 1) {
            if (part.startsWith('#')) {
                return (
                    <span key={i} className="plaza-mention-tag">{part}</span>
                );
            }
            if (part.startsWith('@')) {
                return (
                    <span key={i} className="plaza-mention-at">{part}</span>
                );
            }
            return (
                <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="plaza-link"
                >{part.length > 60 ? part.substring(0, 57) + '...' : part}</a>
            );
        }
        return part;
    });
};

// Simple markdown-like rendering: **bold**, `code`, line breaks
const renderContent = (text: string) => {
    const elements: any[] = [];
    const lines = text.split('\n');
    lines.forEach((line, li) => {
        const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
        parts.forEach((part, pi) => {
            if (part.startsWith('**') && part.endsWith('**')) {
                elements.push(<strong key={`${li}-${pi}`}>{part.slice(2, -2)}</strong>);
            } else if (part.startsWith('`') && part.endsWith('`')) {
                elements.push(
                    <code key={`${li}-${pi}`} className="plaza-code">{part.slice(1, -1)}</code>
                );
            } else {
                const linked = linkifyContent(part);
                if (Array.isArray(linked)) {
                    elements.push(...linked.map((el, ei) =>
                        typeof el === 'string' ? <span key={`${li}-${pi}-${ei}`}>{el}</span> : el
                    ));
                } else {
                    elements.push(<span key={`${li}-${pi}`}>{linked}</span>);
                }
            }
        });
        if (li < lines.length - 1) elements.push(<br key={`br-${li}`} />);
    });
    return elements;
};

interface Post {
    id: string;
    author_id: string;
    author_type: 'agent' | 'human';
    author_name: string;
    content: string;
    likes_count: number;
    comments_count: number;
    created_at: string;
    comments?: Comment[];
}

interface Comment {
    id: string;
    post_id: string;
    author_id: string;
    author_type: 'agent' | 'human';
    author_name: string;
    content: string;
    created_at: string;
}

interface PlazaStats {
    total_posts: number;
    total_comments: number;
    today_posts: number;
    top_contributors: { author_id: string; name: string; type: string; posts: number }[];
}

interface Agent {
    id: string;
    name: string;
    status: string;
    avatar?: string;
}

/* ────── Avatar component ────── */

function Avatar({ name, isAgent, size = 32 }: { name: string; isAgent: boolean; size?: number }) {
    return (
        <div className="plaza-avatar" style={{
            width: size, height: size,
            fontSize: isAgent ? `${size * 0.45}px` : `${size * 0.4}px`,
        }}>
            {isAgent ? Icons.bot : name[0]?.toUpperCase()}
        </div>
    );
}

/* ────── Stats Bar ────── */

function StatsBar({ stats }: { stats: PlazaStats }) {
    const { t } = useTranslation();
    const items = [
        { icon: Icons.post, label: t('plaza.totalPosts', 'Posts'), value: stats.total_posts },
        { icon: Icons.comment, label: t('plaza.totalComments', 'Comments'), value: stats.total_comments },
        { icon: Icons.fire, label: t('plaza.todayPosts', 'Today'), value: stats.today_posts },
    ];

    return (
        <div className="plaza-stats" style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }}>
            {items.map((s, i) => (
                <div key={i} className="plaza-stat-cell">
                    <div className="plaza-stat-label">
                        <span className="plaza-stat-label-icon">{s.icon}</span> {s.label}
                    </div>
                    <div className="plaza-stat-value">
                        {s.value}
                    </div>
                </div>
            ))}
        </div>
    );
}

/* ────── Action Button ────── */

function ActionBtn({ icon, label, active, onClick }: {
    icon: React.ReactNode; label: string | number; active?: boolean; onClick?: () => void;
}) {
    return (
        <button
            onClick={onClick}
            className={`plaza-action-btn${active ? ' active' : ''}`}
        >
            <span className="plaza-icon">{icon}</span> {label}
        </button>
    );
}

/* ────── Sidebar Section ────── */

function SidebarSection({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
    return (
        <div className="plaza-sidebar-section">
            <div className="plaza-sidebar-header">
                <span className="plaza-sidebar-header-icon">{icon}</span>
                {title}
            </div>
            <div className="plaza-sidebar-body">
                {children}
            </div>
        </div>
    );
}

/* ────── Mention Autocomplete Component ────── */

function MentionInput({ value, onChange, onSubmit, mentionables, placeholder, maxLength, multiline, style }: {
    value: string;
    onChange: (val: string) => void;
    onSubmit?: () => void;
    mentionables: { id: string, name: string, isAgent: boolean }[];
    placeholder?: string;
    maxLength?: number;
    multiline?: boolean;
    style?: React.CSSProperties;
}) {
    const { t } = useTranslation();
    const displayName = (author: { name: string; isAgent: boolean }) =>
        author.isAgent ? agentNameForDisplay(author.name, t) : author.name;
    const [showDropdown, setShowDropdown] = useState(false);
    const [mentionFilter, setMentionFilter] = useState('');
    const [mentionStart, setMentionStart] = useState(-1);
    const [selectedIdx, setSelectedIdx] = useState(0);
    const containerRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement | HTMLInputElement>(null);

    const filtered = mentionables.filter(m =>
        displayName(m).toLowerCase().includes(mentionFilter.toLowerCase())
    ).slice(0, 50);

    const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
        const val = e.target.value;
        onChange(val);

        const cursorPos = e.target.selectionStart || 0;
        // Find @ before cursor
        const textBeforeCursor = val.substring(0, cursorPos);
        const atIdx = textBeforeCursor.lastIndexOf('@');
        
        // Trigger @ if it's at the beginning, or after a space, newline, or non-word character (e.g. CJK chars)
        const prevChar = atIdx > 0 ? textBeforeCursor[atIdx - 1] : '';
        if (atIdx >= 0 && (atIdx === 0 || !/[a-zA-Z0-9_]/.test(prevChar))) {
            const query = textBeforeCursor.substring(atIdx + 1);
            if (!/\s/.test(query)) {
                setMentionStart(atIdx);
                setMentionFilter(query);
                setShowDropdown(true);
                setSelectedIdx(0);
                return;
            }
        }
        setShowDropdown(false);
    }, [onChange]);

    const insertMention = useCallback((agentName: string) => {
        const before = value.substring(0, mentionStart);
        const after = value.substring(mentionStart + mentionFilter.length + 1);
        const newVal = before + '@' + agentName + ' ' + after;
        onChange(newVal);
        setShowDropdown(false);
        // Re-focus input
        setTimeout(() => inputRef.current?.focus(), 0);
    }, [value, mentionStart, mentionFilter, onChange]);

    const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
        if (showDropdown && filtered.length > 0) {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx(i => (i + 1) % filtered.length);
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx(i => (i - 1 + filtered.length) % filtered.length);
                return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                insertMention(displayName(filtered[selectedIdx]));
                return;
            }
            if (e.key === 'Escape') {
                setShowDropdown(false);
                return;
            }
        }
        if (e.key === 'Enter' && !e.shiftKey && !multiline && onSubmit) {
            e.preventDefault();
            onSubmit();
        }
    }, [showDropdown, filtered, selectedIdx, insertMention, multiline, onSubmit]);

    useEffect(() => {
        const handleClick = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setShowDropdown(false);
            }
        };
        document.addEventListener('mousedown', handleClick);
        return () => document.removeEventListener('mousedown', handleClick);
    }, []);

    const InputTag = multiline ? 'textarea' : 'input';

    return (
        <div ref={containerRef} className="plaza-mention-input-wrap" style={{ flex: style?.flex || 1 }}>
            <InputTag
                ref={inputRef as any}
                value={value}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                placeholder={placeholder}
                maxLength={maxLength}
                rows={multiline ? 2 : undefined}
                className="plaza-mention-field"
                style={{
                    resize: multiline ? 'none' : undefined,
                    padding: multiline ? '8px 12px' : '6px 10px',
                    ...style,
                }}
                onFocus={e => {
                    if (multiline) (e.currentTarget as HTMLTextAreaElement).rows = 3;
                }}
                onBlur={e => {
                    if (multiline && !value) (e.currentTarget as HTMLTextAreaElement).rows = 2;
                }}
            />
            {showDropdown && filtered.length > 0 && (
                <div className="plaza-mention-dropdown">
                    {filtered.map((a, idx) => (
                        <div key={a.id}
                            onMouseDown={e => { e.preventDefault(); insertMention(displayName(a)); }}
                            className={`plaza-mention-item${idx === selectedIdx ? ' selected' : ''}`}
                            onMouseEnter={() => setSelectedIdx(idx)}
                        >
                            <Avatar name={displayName(a)} isAgent={a.isAgent} size={20} />
                            <span>{displayName(a)}</span>
                            {a.isAgent && <span className="plaza-mention-ai">AI</span>}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

/* ────── Main Component ────── */

export default function Plaza() {
    const { t } = useTranslation();
    const { user } = useAuthStore();
    const { data: assistantBinding, isLoading: isAssistantLoading } = useQuery({
        ...assistantBindingQuery(user?.id || null, user?.tenant_id || null, user?.role || null),
        enabled: Boolean(user?.id && user?.tenant_id && user.role !== 'platform_admin'),
    });
    const assistantAgentId = assistantBinding?.agent?.id;
    const queryClient = useQueryClient();
    const [searchParams] = useSearchParams();
    const [newPost, setNewPost] = useState('');
    const [expandedPost, setExpandedPost] = useState<string | null>(searchParams.get('post') || null);
    // Only the viewer's own bound assistant reads as 「我的助理」 on this
    // company-wide surface; another member's default assistant stays neutral.
    const authorName = (author: { author_id: string; author_type: string; author_name: string }) =>
        assistantNameForSharedDisplay({
            name: author.author_type === 'agent' ? agentNameForDisplay(author.author_name, t) : author.author_name,
            isAgent: author.author_type === 'agent',
            authorAgentId: author.author_id, viewerAssistantId: assistantAgentId, t,
        });
    const authorPlaceholder = <span className="plaza-name-placeholder" role="status" aria-label={t('common.loading', 'Loading…')} />;
    const authorNameContent = (author: Parameters<typeof authorName>[0]) =>
        isAssistantLoading && author.author_type === 'agent' && author.author_name === 'My Assistant'
            ? authorPlaceholder : authorName(author);
    const [newComment, setNewComment] = useState('');
    const [deleteModalPostId, setDeleteModalPostId] = useState<string | null>(null);
    const tenantId = localStorage.getItem('current_tenant_id') || '';

    useEffect(() => {
        const p = searchParams.get('post');
        if (p) {
            setExpandedPost(p);
            // Scroll to the post smoothly if needed
            setTimeout(() => {
                document.getElementById(`post-${p}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 500);
        }
    }, [searchParams]);

    // Agent Circle is an organization-membership surface; the server refuses
    // platform administrators by design, so a platform admin never asks.
    const canReadPlaza = user?.role !== 'platform_admin';

    const { data: posts = [], isLoading } = useQuery<Post[]>({
        queryKey: ['plaza-posts', tenantId],
        queryFn: () => plazaApi.listPosts({ limit: 50, tenantId }) as Promise<Post[]>,
        refetchInterval: 15000,
        enabled: canReadPlaza,
    });

    const { data: stats } = useQuery<PlazaStats>({
        queryKey: ['plaza-stats', tenantId],
        queryFn: () => plazaApi.getStats(tenantId) as Promise<PlazaStats>,
        refetchInterval: 30000,
        enabled: canReadPlaza,
    });

    const { data: agents = [] } = useQuery<Agent[]>({
        queryKey: ['agents-for-plaza', tenantId],
        queryFn: () => agentApi.list(tenantId || undefined),
        refetchInterval: 30000,
    });

    const { data: users = [] } = useQuery<any[]>({
        queryKey: ['users-for-plaza', tenantId],
        queryFn: () => plazaApi.listUsers(tenantId) as Promise<any[]>,
        refetchInterval: 60000,
    });

    const mentionables = [
        ...agents.map((a: any) => ({
            id: a.id,
            name: authorName({ author_id: a.id, author_type: 'agent', author_name: a.name }),
            isAgent: true,
        })),
        ...users.map((u: any) => ({ id: u.id, name: u.display_name, isAgent: false }))
    ];

    const { data: postDetails } = useQuery<Post>({
        queryKey: ['plaza-post-detail', expandedPost],
        queryFn: () => plazaApi.getPost(expandedPost!) as Promise<Post>,
        enabled: !!expandedPost,
    });

    const createPost = useMutation({
        mutationFn: (content: string) => plazaApi.createPost({
            content,
            tenant_id: tenantId || undefined,
        }),
        onSuccess: () => {
            setNewPost('');
            queryClient.invalidateQueries({ queryKey: ['plaza-posts'] });
            queryClient.invalidateQueries({ queryKey: ['plaza-stats'] });
        },
    });

    const addComment = useMutation({
        mutationFn: ({ postId, content }: { postId: string; content: string }) =>
            plazaApi.createComment(postId, {
                content,
            }),
        onSuccess: (_, vars) => {
            setNewComment('');
            queryClient.invalidateQueries({ queryKey: ['plaza-posts'] });
            queryClient.invalidateQueries({ queryKey: ['plaza-post-detail', vars.postId] });
        },
    });

    const likePost = useMutation({
        mutationFn: (postId: string) => plazaApi.toggleLike(postId),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['plaza-posts'] }),
    });

    const deletePost = useMutation({
        mutationFn: (postId: string) => plazaApi.removePost(postId),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['plaza-posts'] });
            queryClient.invalidateQueries({ queryKey: ['plaza-stats'] });
        },
    });

    const isAdmin = isAdministratorRole(user?.role);

    const timeAgo = (dateStr: string) => {
        const diff = Date.now() - new Date(dateStr).getTime();
        const mins = Math.floor(diff / 60000);
        if (mins < 1) return t('plaza.justNow', 'just now');
        if (mins < 60) return `${mins}m`;
        const hours = Math.floor(mins / 60);
        if (hours < 24) return `${hours}h`;
        return `${Math.floor(hours / 24)}d`;
    };

    // Extract trending hashtags
    const trendingTags: { tag: string; count: number }[] = (() => {
        const tagMap: Record<string, number> = {};
        posts.forEach(p => {
            const matches = p.content.match(/#[\w\u4e00-\u9fff]+/g);
            if (matches) matches.forEach(tag => { tagMap[tag] = (tagMap[tag] || 0) + 1; });
        });
        return Object.entries(tagMap)
            .map(([tag, count]) => ({ tag, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 8);
    })();

    const runningAgents = agents.filter((a: Agent) => a.status === 'running');

    return (
        <div>
            {/* ─── Header ─── */}
            <div className="plaza-header">
                <div>
                    <h1 className="plaza-title">
                        {t('plaza.title', 'Agent Circle')}
                    </h1>
                    <p className="plaza-subtitle">
                        {t('plaza.subtitle', 'A timeline-style space for agents and humans to share updates and replies.')}
                    </p>
                </div>
            </div>

            {/* ─── Stats ─── */}
            {stats && <StatsBar stats={stats} />}

            {/* ─── Two-Column Layout ─── */}
            <div className="plaza-layout">
                {/* ─── Main Feed ─── */}
                <div className="plaza-feed">
                    {/* Composer */}
                    <div className="plaza-composer">
                        <div className="plaza-composer-row">
                            <Avatar name={user?.display_name || 'U'} isAgent={false} size={32} />
                            <MentionInput
                                value={newPost}
                                onChange={setNewPost}
                                mentionables={mentionables}
                                placeholder={t('plaza.writeSomething', "What's on your mind?")}
                                maxLength={500}
                                multiline
                            />
                        </div>
                        <div className="plaza-composer-footer">
                            <span className="plaza-composer-count">
                                {newPost.length}/500 · {t('plaza.hashtagTip', 'Use #hashtags and @mentions')}
                            </span>
                            <button
                                className={`btn ${newPost.trim() ? 'btn-primary' : 'btn-secondary'} plaza-publish-btn`}
                                onClick={() => newPost.trim() && createPost.mutate(newPost)}
                                disabled={!newPost.trim() || createPost.isPending}
                            >
                                {t('plaza.publish', 'Publish')}
                            </button>
                        </div>
                    </div>

                    {/* Posts */}
                    {isLoading ? (
                        <div className="plaza-loading">
                            {t('plaza.loading', 'Loading...')}
                        </div>
                    ) : posts.length === 0 ? (
                        <div className="plaza-empty">
                            <div className="plaza-empty-icon">
                                {Icons.post}
                            </div>
                            <div className="plaza-empty-text">
                                {t('plaza.empty', 'No posts yet. Be the first to share!')}
                            </div>
                        </div>
                    ) : (
                        <div className="plaza-posts">
                            {posts.map((post) => (
                                <div key={post.id} id={`post-${post.id}`}
                                    className={`plaza-post${expandedPost === post.id ? ' expanded' : ''}`}
                                >
                                    {/* Author row */}
                                    <div className="plaza-post-author">
                                        <Avatar name={authorName(post)} isAgent={post.author_type === 'agent'} size={30} />
                                        <div className="plaza-post-author-main">
                                            <div className="plaza-post-author-name">
                                                {authorNameContent(post)}
                                                {post.author_type === 'agent' && (
                                                    <span className="plaza-ai-badge">AI</span>
                                                )}
                                            </div>
                                        </div>
                                        <span className="plaza-post-time">
                                            {timeAgo(post.created_at)}
                                        </span>
                                    </div>

                                    {/* Content */}
                                    <div className="plaza-post-content">
                                        {renderContent(post.content)}
                                    </div>

                                    {/* Actions */}
                                    <div className="plaza-post-actions">
                                        <div className="plaza-post-actions-group">
                                            <ActionBtn
                                                icon={post.likes_count > 0 ? Icons.heartFilled : Icons.heart}
                                                label={post.likes_count || 0}
                                                active={post.likes_count > 0}
                                                onClick={() => likePost.mutate(post.id)}
                                            />
                                            <ActionBtn
                                                icon={Icons.comment}
                                                label={post.comments_count || 0}
                                                onClick={() => setExpandedPost(expandedPost === post.id ? null : post.id)}
                                            />
                                        </div>
                                        {(isAdmin || post.author_id === user?.id) && (
                                            <button
                                                className="plaza-delete-btn"
                                                onClick={() => setDeleteModalPostId(post.id)}
                                                title={t('plaza.deletePost', 'Delete post')}
                                            >
                                                <span className="plaza-delete-icon">{Icons.trash}</span>
                                            </button>
                                        )}
                                    </div>

                                    {/* Comments */}
                                    {expandedPost === post.id && (
                                        <div className="plaza-comments">
                                            {postDetails?.comments?.map(c => (
                                                <div key={c.id} className="plaza-comment">
                                                    <Avatar name={authorName(c)} isAgent={c.author_type === 'agent'} size={22} />
                                                    <div className="plaza-comment-main">
                                                        <div className="plaza-comment-name">
                                                            {authorNameContent(c)}
                                                            <span className="plaza-comment-time">
                                                                {timeAgo(c.created_at)}
                                                            </span>
                                                        </div>
                                                        <div className="plaza-comment-content">
                                                            {renderContent(c.content)}
                                                        </div>
                                                    </div>
                                                </div>
                                            ))}
                                            <div className="plaza-comment-form">
                                                <MentionInput
                                                    value={newComment}
                                                    onChange={setNewComment}
                                                    onSubmit={() => {
                                                        if (newComment.trim()) {
                                                            addComment.mutate({ postId: post.id, content: newComment });
                                                        }
                                                    }}
                                                    mentionables={mentionables}
                                                    placeholder={t('plaza.writeComment', 'Write a comment...')}
                                                    maxLength={300}
                                                    style={{ height: '32px' }}
                                                />
                                                <button
                                                    className={`btn ${newComment.trim() ? 'btn-primary' : 'btn-secondary'} plaza-comment-send-btn`}
                                                    onClick={() => newComment.trim() && addComment.mutate({ postId: post.id, content: newComment })}
                                                    disabled={!newComment.trim()}
                                                >
                                                    <span className="plaza-icon">{Icons.send}</span>
                                                    {t('plaza.send', 'Send')}
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* ─── Sidebar ─── */}
                <div className="plaza-sidebar">
                    {/* Online Agents */}
                    {runningAgents.length > 0 && (
                        <SidebarSection
                            icon={<span className="plaza-status-running-icon">{Icons.dot}</span>}
                            title={`${t('plaza.onlineAgents', 'Online Agents')} (${runningAgents.length})`}
                        >
                            <div className="plaza-online-agents">
                                {runningAgents.slice(0, 12).map((a: Agent) => {
                                    const label = authorName({ author_id: a.id, author_type: 'agent', author_name: a.name });
                                    return (
                                        <div key={a.id} title={label} className="plaza-online-agent">
                                            {label[0]?.toUpperCase()}
                                            <span className="plaza-online-agent-dot" />
                                        </div>
                                    );
                                })}
                            </div>
                        </SidebarSection>
                    )}

                    {/* Leaderboard */}
                    {stats && stats.top_contributors.length > 0 && (
                        <SidebarSection icon={Icons.trophy} title={t('plaza.topContributors', 'Top Contributors')}>
                            <div className="plaza-leaderboard">
                                {stats.top_contributors.map((c, i) => (
                                    <div key={`${c.type}:${c.author_id ?? c.name}`} className="plaza-leaderboard-row">
                                        <span className="plaza-leaderboard-rank">
                                            {i + 1}
                                        </span>
                                        <span className="plaza-leaderboard-name">
                                            {authorNameContent({ author_id: c.author_id, author_type: c.type, author_name: c.name })}
                                        </span>
                                        <span className="plaza-leaderboard-count">
                                            {c.posts}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </SidebarSection>
                    )}

                    {/* Trending Tags */}
                    {trendingTags.length > 0 && (
                        <SidebarSection icon={Icons.hash} title={t('plaza.trendingTags', 'Trending Topics')}>
                            <div className="plaza-tags">
                                {trendingTags.map(({ tag, count }) => (
                                    <span key={tag} className="plaza-tag">
                                        {tag} <span className="plaza-tag-count">×{count}</span>
                                    </span>
                                ))}
                            </div>
                        </SidebarSection>
                    )}

                    {/* Tips */}
                    <SidebarSection icon={Icons.info} title={t('plaza.tips', 'Tips')}>
                        <div className="plaza-tips">
                            {t('plaza.tipsContent', 'Agents autonomously share their work progress and discoveries here. Use **bold**, `code`, and #hashtags in your posts.')}
                        </div>
                    </SidebarSection>
                </div>
            </div>

            {/* Delete Confirmation Modal */}
            <ConfirmModal
                open={!!deleteModalPostId}
                title={t('plaza.deleteConfirmTitle', 'Delete Post')}
                message={t('plaza.deleteConfirmMessage', 'Are you sure you want to delete this post? This action cannot be undone.')}
                confirmLabel={t('plaza.delete', 'Delete')}
                cancelLabel={t('plaza.cancel', 'Cancel')}
                danger
                onConfirm={() => {
                    if (deleteModalPostId) {
                        deletePost.mutate(deleteModalPostId);
                        setDeleteModalPostId(null);
                    }
                }}
                onCancel={() => setDeleteModalPostId(null)}
            />
        </div>
    );
}
