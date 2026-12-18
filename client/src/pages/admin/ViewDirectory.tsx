import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import PageHeader from '../../components/PageHeader';
import ChoiceModal from '../../components/ChoiceModal';
import { apiService } from '../../services/api';
import { DirectoryEntry, LabReport, Document } from '../../types';
import { useAuth } from '../../context/AuthContext';

const CACHE_TTL_MS = 2 * 60 * 1000;
const directoryCache = new Map<string, { entries: DirectoryEntry[]; timestamp: number }>();

export const clearDirectoryCache = () => {
    directoryCache.clear();
};

const toISODateLocal = (d: Date): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

const getPresetRange = (preset: 'today' | '7d' | 'month' | 'all'): { from: string; to: string } => {
    const now = new Date();
    const today = toISODateLocal(now);
    if (preset === 'today') return { from: today, to: today };
    if (preset === '7d') {
        const start = new Date(now);
        start.setDate(start.getDate() - 6);
        return { from: toISODateLocal(start), to: today };
    }
    if (preset === 'month') {
        const start = new Date(now.getFullYear(), now.getMonth(), 1);
        return { from: toISODateLocal(start), to: today };
    }
    return { from: '', to: '' };
};

const ViewDirectory: React.FC = () => {
    const { user } = useAuth();
    const isClient = user?.role === 'CLIENT';
    const isAdmin = user?.role === 'ADMIN';

    // Default date range: Last 7 Days for fast initial load
    const initialRange = useMemo(() => getPresetRange('7d'), []);
    const [fromDate, setFromDate] = useState<string>(initialRange.from);
    const [toDate, setToDate] = useState<string>(initialRange.to);
    const [activePreset, setActivePreset] = useState<'today' | '7d' | 'month' | 'all' | 'custom'>('7d');

    const [entries, setEntries] = useState<DirectoryEntry[]>([]);
    const [clientReports, setClientReports] = useState<LabReport[]>([]);
    const [clientReceipts, setClientReceipts] = useState<Document[]>([]);
    const [fromCache, setFromCache] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');

    // Modal state for Patient Details, Billing & Reports Upload/View
    const [selectedEntry, setSelectedEntry] = useState<DirectoryEntry | null>(null);
    const [modalReports, setModalReports] = useState<LabReport[]>([]);
    const [isOpenModal, setIsOpenModal] = useState(false);
    const [uploadingCategory, setUploadingCategory] = useState<string | null>(null);
    const [uploadSuccessMsg, setUploadSuccessMsg] = useState<string | null>(null);
    const [uploadErrorMsg, setUploadErrorMsg] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const targetUploadCatRef = useRef<string | null>(null);

    // Choice Modal State for Receipt Delete / Revert
    const [isChoiceModalOpen, setIsChoiceModalOpen] = useState(false);
    const [pendingReceiptId, setPendingReceiptId] = useState<number | null>(null);

    // Custom hover tooltip state for Customer Origin
    const [hoveredTooltip, setHoveredTooltip] = useState<{
        rect: DOMRect;
        originName: string;
        originUid: number | string;
        originType?: string;
        creatorName?: string;
    } | null>(null);

    const loadDirectory = useCallback(async (bypassCache = false) => {
        if (!user) return;
        setIsLoading(true);
        try {
            if (isClient) {
                const [reps, rcpts] = await Promise.all([
                    apiService.getReportsClient(),
                    apiService.getReceipts()
                ]);
                setClientReports(reps);
                setClientReceipts(rcpts);
                setFromCache(false);
            } else {
                const cacheKey = `${fromDate || 'ALL'}|${toDate || 'ALL'}`;
                const cached = !bypassCache ? directoryCache.get(cacheKey) : undefined;
                if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
                    setEntries(cached.entries);
                    setFromCache(true);
                    setIsLoading(false);
                    return;
                }
                const res = await apiService.getAdminDirectory({
                    from: fromDate || undefined,
                    to: toDate || undefined
                });
                const loaded = res.entries || [];
                directoryCache.set(cacheKey, { entries: loaded, timestamp: Date.now() });
                setEntries(loaded);
                setFromCache(false);
            }
        } catch (err) {
            console.error('Failed to load directory', err);
        } finally {
            setIsLoading(false);
        }
    }, [user, isClient, fromDate, toDate]);

    useEffect(() => {
        loadDirectory(false);
    }, [loadDirectory]);

    const applyPreset = (preset: 'today' | '7d' | 'month' | 'all') => {
        const range = getPresetRange(preset);
        setActivePreset(preset);
        setFromDate(range.from);
        setToDate(range.to);
    };

    const filteredEntries = useMemo(() => {
        const q = searchTerm.toLowerCase().trim();
        if (!q) return entries;
        return entries.filter(e =>
            (e.display_doc_id || '').toLowerCase().includes(q) ||
            e.customer_name.toLowerCase().includes(q) ||
            e.display_customer_id.toLowerCase().includes(q) ||
            (e.mobile || '').toLowerCase().includes(q) ||
            (e.created_by_user || '').toLowerCase().includes(q) ||
            (e.lab_name || '').toLowerCase().includes(q)
        );
    }, [entries, searchTerm]);

    // Client View Reports helpers
    const clientReceiptsByCustomerId = useMemo(() => {
        const map: Record<number, Document[]> = {};
        clientReceipts.forEach(r => {
            if (r.customer_id) {
                if (!map[r.customer_id]) map[r.customer_id] = [];
                map[r.customer_id].push(r);
            }
        });
        return map;
    }, [clientReceipts]);

    const filteredClientReports = useMemo(() => {
        const q = searchTerm.toLowerCase().trim();
        let list = [...clientReports];
        if (fromDate || toDate) {
            list = list.filter(rep => {
                const raw = (rep.uploaded_at || '').split(' | ')[0];
                const parts = raw.split('/');
                if (parts.length !== 3) return true;
                const iso = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
                if (fromDate && iso < fromDate) return false;
                if (toDate && iso > toDate) return false;
                return true;
            });
        }
        if (q) {
            list = list.filter(r =>
                r.customer_name.toLowerCase().includes(q) ||
                (r.category || '').toLowerCase().includes(q) ||
                (r.uploaded_at || '').toLowerCase().includes(q) ||
                (r.customer_id && `CUST-${String(r.customer_id).padStart(10, '0')}`.toLowerCase().includes(q))
            );
        }
        list.sort((a, b) => {
            if (!a.is_read && b.is_read) return -1;
            if (a.is_read && !b.is_read) return 1;
            return b.id - a.id;
        });
        return list;
    }, [clientReports, searchTerm, fromDate, toDate]);

    const isReportUnblocked = useMemo(() => {
        if (!user) return true;
        if (user.report_unblocked_until) {
            if (user.report_unblocked_until === 'INFINITE') return true;
            const d = new Date(user.report_unblocked_until);
            if (!isNaN(d.getTime()) && d >= new Date()) return true;
        }
        if (user.report_blocked) return false;
        if (!user.allow_negative_balance) return false;
        if (user.negative_balance_allowed_until) {
            return new Date(user.negative_balance_allowed_until) >= new Date();
        }
        return true;
    }, [user]);

    const isReportViewBlocked =
        user?.role === 'CLIENT' &&
        !isReportUnblocked &&
        (Boolean(user.report_blocked) || (typeof user.wallet_balance !== 'undefined' && user.wallet_balance <= -1));

    const handleDownloadReport = async (report: LabReport) => {
        if (isReportViewBlocked) {
            alert('Report viewing is locked due to an outstanding negative balance (-1 or less). Please clear your balance or contact admin.');
            return;
        }
        try {
            const response = await fetch(`/api/reports/${report.id}/download`);
            if (response.status === 403) {
                const errData = await response.json();
                alert(errData.message || 'Viewing blocked: Report viewing is locked for negative balance (-1 or less).');
                return;
            }
            if (!response.ok) throw new Error('File download failed');

            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.style.display = 'none';
            a.href = url;
            const sanitizedCustomerName = report.customer_name.replace(/[^a-zA-Z0-9]/g, '_');
            const sanitizedCategory = (report.category || 'report').toLowerCase().replace(/\s+/g, '_');
            a.download = `${sanitizedCustomerName}_${sanitizedCategory}.pdf`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);

            if (isClient && !report.is_read) {
                loadDirectory(true);
                setModalReports(prev => prev.map(r => r.id === report.id ? { ...r, is_read: true } : r));
            }
        } catch (err) {
            console.error('Download failed:', err);
            alert('Failed to download file.');
        }
    };

    const handleViewReport = async (report: LabReport) => {
        if (isReportViewBlocked) {
            alert('Report viewing is locked due to an outstanding negative balance (-1 or less). Please clear your balance or contact admin.');
            return;
        }
        window.open(`/api/reports/${report.id}/download?inline=true`, '_blank');
        if (isClient && !report.is_read) {
            try {
                await apiService.markReportAsRead(report.id);
                loadDirectory(true);
                setModalReports(prev => prev.map(r => r.id === report.id ? { ...r, is_read: true } : r));
            } catch (err) {
                console.error(err);
            }
        }
    };

    const handleOpenEntryModal = (entry: DirectoryEntry) => {
        setSelectedEntry(entry);
        setModalReports(entry.reports || []);
        setUploadSuccessMsg(null);
        setUploadErrorMsg(null);
        setIsOpenModal(true);
    };

    const groupedModalReports = useMemo(() => {
        const groups: Record<string, LabReport[]> = {
            'With Header': [],
            'Without Header': [],
            'Bill': [],
            'Others': []
        };
        modalReports.forEach(r => {
            const cat = r.category || 'Others';
            if (groups[cat]) groups[cat].push(r);
            else groups['Others'].push(r);
        });
        return groups;
    }, [modalReports]);

    const selectedCustomerEntries = useMemo(() => {
        if (!selectedEntry) return [];
        return entries.filter(e => e.customer_id === selectedEntry.customer_id && e.receipt_id !== null);
    }, [entries, selectedEntry]);

    const handleTriggerCategoryUpload = (category: string) => {
        targetUploadCatRef.current = category;
        if (fileInputRef.current) {
            fileInputRef.current.value = '';
            fileInputRef.current.click();
        }
    };

    const handleUploadFile = async (category: string, file: File) => {
        if (!selectedEntry) return;
        if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
            alert('Only PDF files are allowed.');
            return;
        }
        const resolvedClientId = selectedEntry.origin_uid || user?.id;
        if (!resolvedClientId) {
            alert('Could not determine client ID for this customer.');
            return;
        }

        try {
            setUploadingCategory(category);
            setUploadErrorMsg(null);
            const formData = new FormData();
            formData.append('client_id', String(resolvedClientId));
            formData.append('customer_id', String(selectedEntry.customer_id));
            formData.append('category', category);
            formData.append('report', file);

            await apiService.uploadReport(formData);
            const allReps = await apiService.getReportsAdmin();
            const custReps = allReps.filter(r => r.customer_id === selectedEntry.customer_id);
            setModalReports(custReps);
            clearDirectoryCache();
            loadDirectory(true);
            setUploadSuccessMsg(`Uploaded ${file.name} to ${category}!`);
            setTimeout(() => setUploadSuccessMsg(null), 3500);
        } catch (err: any) {
            console.error('Upload failed:', err);
            setUploadErrorMsg(err.message || 'Failed to upload report');
            setTimeout(() => setUploadErrorMsg(null), 4000);
        } finally {
            setUploadingCategory(null);
        }
    };

    const handleModalFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files.length > 0 && targetUploadCatRef.current) {
            handleUploadFile(targetUploadCatRef.current, e.target.files[0]);
        }
    };

    const handleModalDrop = (e: React.DragEvent<HTMLDivElement>, category: string) => {
        e.preventDefault();
        if (!isAdmin) return;
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            handleUploadFile(category, e.dataTransfer.files[0]);
        }
    };

    const handleDeleteModalReport = async (reportId: number) => {
        if (!window.confirm('Are you sure you want to delete this report?')) return;
        try {
            await apiService.deleteReport(reportId);
            setModalReports(prev => prev.filter(r => r.id !== reportId));
            clearDirectoryCache();
            loadDirectory(true);
        } catch (err: any) {
            alert(err.message || 'Failed to delete report');
        }
    };

    const handleReceiptDeleteAction = async (revert: boolean) => {
        if (!pendingReceiptId) return;
        try {
            if (revert) await apiService.revertReceipt(pendingReceiptId);
            else await apiService.deleteReceipt(pendingReceiptId);
            clearDirectoryCache();
            await loadDirectory(true);
        } catch (err) {
            alert(`Action failed: ${err}`);
        }
    };

    const handleDeleteCustomer = async (entry: DirectoryEntry, e: React.MouseEvent) => {
        e.stopPropagation();
        if (!window.confirm(`Are you sure you want to delete customer ${entry.customer_name}? This will remove them from the directory, but preserve all their receipt and ledger history.`)) {
            return;
        }
        try {
            await apiService.deleteCustomer(entry.customer_id);
            clearDirectoryCache();
            await loadDirectory(true);
        } catch (err: any) {
            alert(`Failed to delete: ${err.message || err}`);
        }
    };

    const categories = [
        { id: 'With Header', label: 'With Header', icon: 'fa-file-invoice', color: 'indigo' },
        { id: 'Without Header', label: 'Without Header', icon: 'fa-file-signature', color: 'amber' },
        { id: 'Bill', label: 'Bill', icon: 'fa-receipt', color: 'emerald' },
        { id: 'Others', label: 'Others', icon: 'fa-ellipsis-h', color: 'slate' }
    ] as const;

    return (
        <div className="p-3 sm:p-6 max-w-7xl mx-auto space-y-6">
            <div className="bg-white p-4 sm:p-6 rounded-xl shadow-sm border border-gray-200">
                <PageHeader
                    title={isClient ? 'View Reports' : 'View Directory'}
                    showActingAs={false}
                />

                {/* Client Negative Balance Lock Warning */}
                {isClient && isReportViewBlocked && (
                    <div className="mb-6 p-4 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs font-bold flex items-center gap-3">
                        <i className="fa-solid fa-lock text-rose-600 text-base"></i>
                        <span>Report viewing is locked due to an outstanding negative balance (-1 or less). Please clear your balance or contact admin.</span>
                    </div>
                )}

                {/* Calendar Date Range Filter + Cache Controls + Search */}
                <div className="bg-slate-50 border border-slate-200 p-3.5 rounded-xl mb-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        {[
                            { id: 'today', label: 'Today' },
                            { id: '7d', label: 'Last 7 Days' },
                            { id: 'month', label: 'This Month' },
                            { id: 'all', label: 'All Dates' }
                        ].map(p => (
                            <button
                                key={p.id}
                                type="button"
                                onClick={() => applyPreset(p.id as any)}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer ${
                                    activePreset === p.id
                                        ? 'bg-slate-800 text-white border-slate-800 shadow-xs'
                                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                                }`}
                            >
                                {p.label}
                            </button>
                        ))}
                        <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2 py-1">
                            <i className="fa-solid fa-calendar-days text-slate-400 text-xs"></i>
                            <input
                                type="date"
                                value={fromDate}
                                onChange={e => {
                                    setActivePreset('custom');
                                    setFromDate(e.target.value);
                                }}
                                className="text-xs font-semibold text-slate-700 outline-none bg-transparent"
                                aria-label="From Date"
                            />
                            <span className="text-xs text-slate-400 font-bold">–</span>
                            <input
                                type="date"
                                value={toDate}
                                onChange={e => {
                                    setActivePreset('custom');
                                    setToDate(e.target.value);
                                }}
                                className="text-xs font-semibold text-slate-700 outline-none bg-transparent"
                                aria-label="To Date"
                            />
                        </div>
                        {!isClient && (
                            <button
                                type="button"
                                onClick={() => loadDirectory(true)}
                                className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-blue-50 hover:text-blue-600 text-slate-600 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                                title="Force live reload bypassing cache"
                            >
                                <i className={`fa-solid fa-rotate ${isLoading ? 'fa-spin' : ''}`}></i>
                                <span>{fromCache ? 'Cached' : 'Live'}</span>
                            </button>
                        )}
                    </div>

                    <div className="search-container w-full lg:w-80 bg-white shadow-sm">
                        <i className="fa-solid fa-magnifying-glass text-gray-700 text-xs mr-2"></i>
                        <input
                            type="search"
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                            placeholder={isClient ? 'Search by Patient, Category, Date...' : 'Search Receipt, Patient, ID, Mobile...'}
                            className="search-input"
                        />
                    </div>
                </div>

                {/* CLIENT VIEW: View Reports */}
                {isClient ? (
                    <fieldset className="border-2 border-gray-300 p-4 md:p-6 rounded-xl min-w-0">
                        <legend className="px-3 flex items-center gap-2">
                            <div className="w-7 h-7 rounded bg-gray-800 flex items-center justify-center text-white shadow-sm">
                                <i className="fa-solid fa-file-medical text-xs"></i>
                            </div>
                            <span className="text-base md:text-lg font-bold text-gray-800 uppercase tracking-tight">My Lab Reports</span>
                        </legend>

                        <div className="overflow-x-auto rounded-lg border border-gray-200">
                            <table className="w-full min-w-[700px] bg-white divide-y divide-gray-200">
                                <thead className="bg-gray-50">
                                    <tr>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Patient Details</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Category</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Receipt Ref</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Uploaded At</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Status</th>
                                        <th className="py-3 px-4 text-right text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100 text-sm">
                                    {isLoading ? (
                                        <tr><td colSpan={6} className="text-center py-12 text-gray-400 italic text-sm">Synchronizing your reports...</td></tr>
                                    ) : filteredClientReports.length === 0 ? (
                                        <tr><td colSpan={6} className="text-center py-12 text-gray-400 italic text-sm">No lab reports found.</td></tr>
                                    ) : (
                                        filteredClientReports.map(report => {
                                            const custReceipts = report.customer_id ? (clientReceiptsByCustomerId[report.customer_id] || []) : [];
                                            const linkedReceipt = custReceipts[0];
                                            return (
                                                <tr
                                                    key={report.id}
                                                    onClick={() => handleViewReport(report)}
                                                    className="hover:bg-slate-50 border-b border-slate-100 cursor-pointer transition-colors"
                                                >
                                                    <td className="py-3 px-4">
                                                        <div className="font-bold text-gray-800 text-sm">{report.customer_name}</div>
                                                        {report.customer_id && (
                                                            <div className="text-[10px] text-gray-400 font-mono italic">
                                                                CUST-{String(report.customer_id).padStart(10, '0')}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-150">
                                                            {report.category || 'Standard'}
                                                        </span>
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        {linkedReceipt ? (
                                                            <span className="font-mono text-xs font-bold text-indigo-600">{linkedReceipt.display_doc_id}</span>
                                                        ) : (
                                                            <span className="text-xs text-gray-400 font-mono italic">N/A</span>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4 text-xs font-semibold text-gray-500">{report.uploaded_at}</td>
                                                    <td className="py-3 px-4">
                                                        {!report.is_read ? (
                                                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-black bg-rose-50 text-rose-600 border border-rose-200 animate-pulse">
                                                                Unread
                                                            </span>
                                                        ) : (
                                                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-150">
                                                                Viewed
                                                            </span>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                                                        <div className="flex gap-2 justify-end">
                                                            <button
                                                                onClick={() => handleViewReport(report)}
                                                                className={`w-8 h-8 flex items-center justify-center rounded border transition-all ${
                                                                    isReportViewBlocked
                                                                        ? 'bg-slate-100 text-slate-400 cursor-not-allowed border-slate-200'
                                                                        : 'bg-slate-50 text-slate-600 hover:bg-indigo-600 hover:text-white border-slate-200'
                                                                }`}
                                                                title={isReportViewBlocked ? 'Viewing Locked' : 'View PDF'}
                                                            >
                                                                <i className={`fa-solid ${isReportViewBlocked ? 'fa-lock' : 'fa-eye'} text-xs`}></i>
                                                            </button>
                                                            <button
                                                                onClick={() => handleDownloadReport(report)}
                                                                className={`w-8 h-8 flex items-center justify-center rounded border transition-all ${
                                                                    isReportViewBlocked
                                                                        ? 'bg-slate-100 text-slate-400 cursor-not-allowed border-slate-200'
                                                                        : 'bg-slate-50 text-slate-600 hover:bg-green-600 hover:text-white border-slate-200'
                                                                }`}
                                                                title={isReportViewBlocked ? 'Download Locked' : 'Download PDF'}
                                                            >
                                                                <i className={`fa-solid ${isReportViewBlocked ? 'fa-lock' : 'fa-download'} text-xs`}></i>
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </fieldset>
                ) : (
                    /* ADMIN / STAFF UNIFIED VIEW DIRECTORY (NO TABS) */
                    <fieldset className="border-2 border-gray-300 p-4 md:p-6 rounded-xl min-w-0">
                        <legend className="px-3 flex items-center gap-2">
                            <div className="w-7 h-7 rounded bg-gray-800 flex items-center justify-center text-white shadow-sm">
                                <i className="fa-solid fa-folder-open text-xs"></i>
                            </div>
                            <span className="text-base md:text-lg font-bold text-gray-800 uppercase tracking-tight">
                                View Directory ({filteredEntries.length})
                            </span>
                        </legend>

                        <div className="overflow-x-auto rounded-lg border border-gray-200">
                            <table className="w-full min-w-[920px] bg-white divide-y divide-gray-200">
                                <thead className="bg-gray-50">
                                    <tr>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Receipt / Date</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Patient &amp; Contact</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Billing &amp; Origin</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Reports</th>
                                        <th className="py-3 px-4 text-right text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100 text-sm">
                                    {isLoading ? (
                                        <tr><td colSpan={5} className="text-center py-12 text-gray-400 italic text-sm">Loading unified directory...</td></tr>
                                    ) : filteredEntries.length === 0 ? (
                                        <tr><td colSpan={5} className="text-center py-12 text-gray-400 italic text-sm">No records found for this date range / search.</td></tr>
                                    ) : (
                                        filteredEntries.map(entry => {
                                            const hasUnseen = entry.unread_report_count > 0;
                                            return (
                                                <tr
                                                    key={entry.row_key}
                                                    onClick={() => handleOpenEntryModal(entry)}
                                                    className="hover:bg-slate-50 border-b border-slate-100 cursor-pointer transition-colors group"
                                                >
                                                    {/* Receipt & Date */}
                                                    <td className="py-3 px-4">
                                                        {entry.display_doc_id ? (
                                                            <div
                                                                className="text-sm font-bold text-gray-800"
                                                                title={`${entry.display_doc_id}${entry.origin_name ? ` - ${entry.origin_name}` : ''}`}
                                                            >
                                                                {entry.display_doc_id}
                                                                {entry.lab_name && entry.lab_name !== 'N/A' && (
                                                                    <span className="ml-2 text-[9px] text-slate-400 font-bold uppercase tracking-wider">
                                                                        {entry.lab_name}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        ) : (
                                                            <span className="text-xs font-bold text-slate-400 italic">No Receipt</span>
                                                        )}
                                                        <div className="text-[10px] text-gray-400 font-mono italic">{entry.display_date}</div>
                                                    </td>

                                                    {/* Patient & Contact */}
                                                    <td className="py-3 px-4">
                                                        <div className="flex items-center gap-2">
                                                            <div
                                                                className={`text-sm font-bold text-gray-800 ${isAdmin ? 'cursor-help hover:text-indigo-600 transition-colors' : ''}`}
                                                                onMouseEnter={isAdmin ? (e) => {
                                                                    const rect = e.currentTarget.getBoundingClientRect();
                                                                    setHoveredTooltip({
                                                                        rect,
                                                                        originName: entry.origin_name || entry.creator_name || 'System / Direct',
                                                                        originUid: entry.origin_uid || 'N/A',
                                                                        originType: entry.origin_type || 'User',
                                                                        creatorName: entry.creator_name
                                                                    });
                                                                } : undefined}
                                                                onMouseLeave={isAdmin ? () => setHoveredTooltip(null) : undefined}
                                                            >
                                                                {entry.customer_name}
                                                            </div>
                                                            {hasUnseen && (
                                                                <span
                                                                    className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-red-600 text-white font-extrabold text-[9px] shrink-0 animate-pulse"
                                                                    title="Unread Report Attached!"
                                                                >
                                                                    !
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="text-[10px] text-gray-400 font-mono italic flex items-center gap-2">
                                                            <span>{entry.display_customer_id}</span>
                                                            {entry.mobile && <span>• {entry.mobile}</span>}
                                                        </div>
                                                    </td>

                                                    {/* Billing & Origin */}
                                                    <td className="py-3 px-4">
                                                        <div className="flex items-center gap-2">
                                                            {entry.display_amount ? (
                                                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-bold bg-green-50 text-green-700 border border-green-100">
                                                                    {entry.display_amount}
                                                                </span>
                                                            ) : (
                                                                <span className="text-[11px] text-slate-400">—</span>
                                                            )}
                                                            {entry.num_tests > 0 && (
                                                                <span className="text-[10px] font-bold text-slate-500">
                                                                    {entry.num_tests} tests
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="text-[10px] text-gray-500 mt-0.5 truncate max-w-[220px]">
                                                            <i className="fa-solid fa-user-pen text-[9px] text-gray-300 mr-1"></i>
                                                            {entry.created_by_user}
                                                        </div>
                                                    </td>

                                                    {/* Reports Count Pill */}
                                                    <td className="py-3 px-4">
                                                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border ${
                                                            hasUnseen
                                                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                                                : entry.report_count > 0
                                                                    ? 'bg-indigo-50 text-indigo-700 border-indigo-100'
                                                                    : 'bg-slate-50 text-slate-400 border-slate-200'
                                                        }`}>
                                                            <i className="fa-solid fa-file-medical text-[10px]"></i>
                                                            <span>{entry.report_count} File{entry.report_count === 1 ? '' : 's'}</span>
                                                        </span>
                                                    </td>

                                                    {/* Unified Actions */}
                                                    <td className="py-3 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                                                        <div className="flex justify-end gap-1.5">
                                                            {entry.receipt_id && (
                                                                <>
                                                                    <Link
                                                                        to={`/receipt/${entry.receipt_id}`}
                                                                        className="w-8 h-8 inline-flex items-center justify-center bg-gray-50 text-gray-500 hover:bg-blue-600 hover:text-white rounded border border-gray-100 transition-all shadow-sm"
                                                                        title="View Receipt"
                                                                    >
                                                                        <i className="fa-solid fa-eye text-xs"></i>
                                                                    </Link>
                                                                    {isAdmin && (
                                                                        <>
                                                                            <Link
                                                                                to={`/admin/receipts/edit/${entry.receipt_id}`}
                                                                                className="w-8 h-8 inline-flex items-center justify-center bg-gray-50 text-gray-500 hover:bg-yellow-500 hover:text-white rounded border border-gray-100 transition-all shadow-sm"
                                                                                title="Edit Receipt"
                                                                            >
                                                                                <i className="fa-solid fa-pen text-xs"></i>
                                                                            </Link>
                                                                            <button
                                                                                onClick={() => {
                                                                                    setPendingReceiptId(entry.receipt_id);
                                                                                    setIsChoiceModalOpen(true);
                                                                                }}
                                                                                className="w-8 h-8 inline-flex items-center justify-center bg-red-50 text-red-500 hover:bg-red-600 hover:text-white rounded border border-red-100 transition-all shadow-sm"
                                                                                title="Delete / Revert Receipt"
                                                                            >
                                                                                <i className="fa-solid fa-file-circle-xmark text-xs"></i>
                                                                            </button>
                                                                        </>
                                                                    )}
                                                                </>
                                                            )}
                                                            {isAdmin && (
                                                                <>
                                                                    <Link
                                                                        to={`/admin/customers/edit/${entry.customer_id}`}
                                                                        className="w-8 h-8 inline-flex items-center justify-center bg-slate-50 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded border border-slate-100 transition-all"
                                                                        title="Edit Customer Profile"
                                                                    >
                                                                        <i className="fa-solid fa-user-pen text-xs"></i>
                                                                    </Link>
                                                                    <button
                                                                        onClick={(e) => handleDeleteCustomer(entry, e)}
                                                                        className="w-8 h-8 inline-flex items-center justify-center bg-slate-50 text-slate-400 hover:bg-red-600 hover:text-white rounded border border-slate-100 transition-all"
                                                                        title="Delete Customer"
                                                                    >
                                                                        <i className="fa-solid fa-trash-can text-xs"></i>
                                                                    </button>
                                                                </>
                                                            )}
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </fieldset>
                )}
            </div>

            {/* Patient Details & Reports Upload/View Modal */}
            {isOpenModal && selectedEntry && (
                <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-2xl border border-slate-100 shadow-2xl max-w-xl w-full max-h-[85vh] flex flex-col overflow-hidden">
                        <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                            <span className="text-xs font-bold text-slate-400 uppercase tracking-widest">Patient Details &amp; Reports</span>
                            <button
                                onClick={() => setIsOpenModal(false)}
                                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-200 hover:text-slate-700 transition-all"
                            >
                                <i className="fa-solid fa-xmark text-sm"></i>
                            </button>
                        </div>

                        <div className="p-6 overflow-y-auto bg-white flex-1">
                            <div className="text-center">
                                <div className="w-20 h-20 bg-indigo-50 rounded-full flex items-center justify-center text-indigo-600 shadow-inner mx-auto mb-3 border border-indigo-100 relative">
                                    <i className="fa-solid fa-circle-user text-5xl"></i>
                                </div>
                                <h4 className="text-lg font-extrabold text-slate-800">{selectedEntry.customer_name}</h4>
                                <p className="text-[10px] text-slate-400 font-mono italic uppercase tracking-wider mt-0.5">{selectedEntry.display_customer_id}</p>

                                <div className="flex flex-wrap justify-center gap-x-4 gap-y-2 mt-3.5 text-xs text-slate-600 font-bold bg-slate-50 p-3 rounded-xl border border-slate-100 max-w-md mx-auto">
                                    <div className="flex items-center gap-1.5"><i className="fa-solid fa-phone text-slate-400 text-[10px]"></i>{selectedEntry.mobile || 'No Mobile'}</div>
                                    <div className="flex items-center gap-1.5"><i className={`fa-solid ${selectedEntry.gender === 'Male' ? 'fa-mars text-blue-500' : 'fa-venus text-pink-500'} text-[10px]`}></i>{selectedEntry.gender || 'N/A'}</div>
                                    <div className="flex items-center gap-1.5"><i className="fa-solid fa-calendar text-slate-400 text-[10px]"></i>{selectedEntry.dob_formatted !== 'N/A' ? selectedEntry.dob_formatted : selectedEntry.display_age}</div>
                                </div>
                            </div>

                            <div className="border-t border-slate-100 pt-5 mt-5">
                                <div className="flex items-center justify-between mb-4">
                                    <h5 className="text-xs font-extrabold uppercase tracking-widest text-slate-500 flex items-center gap-2">
                                        <span>Reports &amp; Documents</span>
                                    </h5>
                                    {isAdmin && (
                                        <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 border border-indigo-100 px-2.5 py-0.5 rounded-full">
                                            Admin Upload Active
                                        </span>
                                    )}
                                </div>

                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    onChange={handleModalFileChange}
                                    accept=".pdf,application/pdf"
                                    className="hidden"
                                />

                                {uploadSuccessMsg && (
                                    <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs font-bold flex items-center gap-2">
                                        <i className="fa-solid fa-circle-check text-emerald-600"></i>
                                        <span>{uploadSuccessMsg}</span>
                                    </div>
                                )}

                                {uploadErrorMsg && (
                                    <div className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs font-bold flex items-center gap-2">
                                        <i className="fa-solid fa-triangle-exclamation text-rose-600"></i>
                                        <span>{uploadErrorMsg}</span>
                                    </div>
                                )}

                                <div className="grid grid-cols-2 gap-4">
                                    {categories.map(cat => {
                                        const files = groupedModalReports[cat.id] || [];
                                        const isUploading = uploadingCategory === cat.id;

                                        if (files.length === 0) {
                                            if (isAdmin) {
                                                return (
                                                    <div
                                                        key={cat.id}
                                                        onDragOver={(e) => e.preventDefault()}
                                                        onDrop={(e) => handleModalDrop(e, cat.id)}
                                                        onClick={() => !isUploading && handleTriggerCategoryUpload(cat.id)}
                                                        className="border-2 border-dashed border-slate-300 hover:border-indigo-500 rounded-2xl p-4 transition-all text-center space-y-2 flex flex-col items-center justify-center min-h-[120px] bg-slate-50/70 hover:bg-indigo-50/40 cursor-pointer group"
                                                    >
                                                        <div className="w-9 h-9 rounded-full bg-white shadow-sm flex items-center justify-center text-indigo-600">
                                                            <i className={`fa-solid ${isUploading ? 'fa-spinner fa-spin' : cat.icon} text-sm`}></i>
                                                        </div>
                                                        <div>
                                                            <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-700">{cat.label}</div>
                                                            <div className="text-[9px] font-bold text-slate-400 mt-0.5">0 Documents</div>
                                                        </div>
                                                        <span className="text-[9px] font-bold text-indigo-600 flex items-center gap-1">
                                                            <i className="fa-solid fa-cloud-arrow-up text-[9px]"></i>
                                                            <span>{isUploading ? 'Uploading...' : 'Click or Drop PDF'}</span>
                                                        </span>
                                                    </div>
                                                );
                                            }
                                            return (
                                                <div key={cat.id} className="border border-slate-100 rounded-2xl p-4 text-center space-y-2 flex flex-col items-center justify-center min-h-[120px] bg-slate-50/50 text-slate-400 opacity-60">
                                                    <div className="w-9 h-9 rounded-full bg-white shadow-sm flex items-center justify-center">
                                                        <i className={`fa-solid ${cat.icon} text-sm`}></i>
                                                    </div>
                                                    <div>
                                                        <div className="text-[11px] font-extrabold uppercase tracking-wider">{cat.label}</div>
                                                        <div className="text-[9px] font-bold opacity-75 mt-0.5">0 Document(s)</div>
                                                    </div>
                                                </div>
                                            );
                                        }

                                        return (
                                            <div
                                                key={cat.id}
                                                onDragOver={(e) => { if (isAdmin) e.preventDefault(); }}
                                                onDrop={(e) => { if (isAdmin) handleModalDrop(e, cat.id); }}
                                                onClick={() => handleViewReport(files[0])}
                                                className="border rounded-2xl p-4 transition-all text-center space-y-2 flex flex-col items-center justify-center min-h-[120px] bg-indigo-50/50 border-indigo-100 text-indigo-900 cursor-pointer"
                                            >
                                                <div className="w-full flex items-center justify-between">
                                                    <div className="w-8 h-8 rounded-full bg-white shadow-sm flex items-center justify-center">
                                                        <i className={`fa-solid ${cat.icon} text-xs`}></i>
                                                    </div>
                                                    {isAdmin && (
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                handleTriggerCategoryUpload(cat.id);
                                                            }}
                                                            disabled={isUploading}
                                                            className="px-2 py-0.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[9px] font-black uppercase flex items-center gap-1"
                                                        >
                                                            <i className={`fa-solid ${isUploading ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-up'} text-[8px]`}></i>
                                                            <span>{isUploading ? 'Uploading...' : 'Upload'}</span>
                                                        </button>
                                                    )}
                                                </div>
                                                <div>
                                                    <div className="text-[11px] font-extrabold uppercase tracking-wider">{cat.label}</div>
                                                    <div className="text-[9px] font-bold opacity-75 mt-0.5">{files.length} Document(s)</div>
                                                </div>
                                                <div className="w-full mt-2 space-y-1.5" onClick={(e) => e.stopPropagation()}>
                                                    {files.map(report => (
                                                        <div key={report.id} className="bg-white p-1.5 rounded-lg text-[10px] text-slate-800 font-bold flex items-center justify-between gap-1 shadow-sm">
                                                            <span className="truncate">{report.uploaded_at.split(' | ')[0]}</span>
                                                            <div className="flex gap-1 shrink-0">
                                                                <button onClick={() => handleViewReport(report)} className="w-5 h-5 flex items-center justify-center rounded bg-slate-50 hover:bg-indigo-600 hover:text-white" title="View PDF">
                                                                    <i className="fa-solid fa-eye text-[8px]"></i>
                                                                </button>
                                                                <button onClick={() => handleDownloadReport(report)} className="w-5 h-5 flex items-center justify-center rounded bg-slate-50 hover:bg-green-600 hover:text-white" title="Download PDF">
                                                                    <i className="fa-solid fa-download text-[8px]"></i>
                                                                </button>
                                                                {isAdmin && (
                                                                    <button onClick={() => handleDeleteModalReport(report.id)} className="w-5 h-5 flex items-center justify-center rounded bg-slate-50 hover:bg-red-600 hover:text-white text-slate-400" title="Delete Report">
                                                                        <i className="fa-solid fa-trash-can text-[8px]"></i>
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Linked Receipts in Selected Range */}
                            {selectedCustomerEntries.length > 0 && (
                                <div className="border-t border-slate-100 pt-5 mt-5">
                                    <h5 className="text-xs font-extrabold uppercase tracking-widest text-slate-500 flex items-center gap-2 mb-3">
                                        <i className="fa-solid fa-file-invoice-dollar text-indigo-500 text-sm"></i>
                                        <span>Receipts</span>
                                    </h5>
                                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                                        {selectedCustomerEntries.map(rcpt => (
                                            <div key={rcpt.row_key} className="bg-slate-50 p-3 rounded-xl border border-slate-100 flex items-center justify-between gap-3">
                                                <div>
                                                    <div className="text-xs font-black text-slate-800">
                                                        {rcpt.display_doc_id} <span className="text-[9px] text-slate-400 font-bold uppercase ml-1">{rcpt.lab_name}</span>
                                                    </div>
                                                    <div className="text-[10px] text-slate-400 font-mono">{rcpt.display_date}</div>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <span className="px-2 py-0.5 rounded text-[11px] font-black bg-indigo-50 text-indigo-700 border border-indigo-100">
                                                        {rcpt.display_amount}
                                                    </span>
                                                    <Link to={`/receipt/${rcpt.receipt_id}`} className="w-7 h-7 flex items-center justify-center bg-white hover:bg-indigo-600 hover:text-white text-slate-400 rounded-lg border border-slate-200" title="View Receipt">
                                                        <i className="fa-solid fa-file-pdf text-[11px]"></i>
                                                    </Link>
                                                    {isAdmin && (
                                                        <Link to={`/admin/receipts/edit/${rcpt.receipt_id}`} className="w-7 h-7 flex items-center justify-center bg-white hover:bg-yellow-500 hover:text-white text-slate-400 rounded-lg border border-slate-200" title="Edit Receipt">
                                                            <i className="fa-solid fa-pen text-[10px]"></i>
                                                        </Link>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            <ChoiceModal
                isOpen={isChoiceModalOpen}
                onClose={() => setIsChoiceModalOpen(false)}
                title="Manage Receipt"
                message="Select an action for this receipt. Revert will reverse the associated wallet transaction, while Delete will only remove this record from the ledger."
                onRevert={() => handleReceiptDeleteAction(true)}
                onDelete={() => handleReceiptDeleteAction(false)}
            />

            {hoveredTooltip && (
                <div
                    style={{
                        top: `${hoveredTooltip.rect.top - 14}px`,
                        left: `${hoveredTooltip.rect.left}px`,
                        transform: 'translateY(-100%)',
                        maxWidth: '340px'
                    }}
                    className="fixed z-[999999] pointer-events-none bg-slate-950/95 backdrop-blur-md text-white rounded-2xl p-3 px-3.5 shadow-2xl border-2 border-slate-700"
                >
                    <div className="text-[9px] uppercase font-sans tracking-wider font-extrabold text-slate-400 mb-1 flex items-center gap-1.5">
                        <i className="fa-solid fa-seedling text-indigo-400 text-[10px]"></i>
                        <span>Customer Origin</span>
                    </div>
                    <div className="text-[12px] font-bold text-white flex items-center gap-1.5 tracking-wide">
                        <i className="fa-solid fa-user-tie text-indigo-400 text-[10px]"></i>
                        <span>{hoveredTooltip.originName}</span>
                    </div>
                    <div className="text-[10px] font-semibold text-indigo-300 font-mono mt-1 pt-1 border-t border-slate-800 flex items-center justify-between gap-3">
                        <span className="text-slate-400 text-[9px] uppercase font-sans tracking-wider font-extrabold">User / Client UID:</span>
                        <span className="text-emerald-400 font-black">#{String(hoveredTooltip.originUid).padStart(4, '0')}</span>
                    </div>
                    {hoveredTooltip.originType && (
                        <div className="text-[9px] text-slate-400 mt-1 flex items-center justify-between gap-3">
                            <span className="font-sans">Origin Type:</span>
                            <span className="text-indigo-300 font-semibold">{hoveredTooltip.originType}</span>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default ViewDirectory;
