import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Link, useLocation } from 'react-router-dom';
import PageHeader from '../../components/PageHeader';
import ChoiceModal from '../../components/ChoiceModal';
import { apiService } from '../../services/api';
import { DirectoryEntry, LabReport, Document, FormattedCustomer, Receipt } from '../../types';
import { useAuth } from '../../context/AuthContext';

const CACHE_TTL_MS = 2 * 60 * 1000;
const directoryCache = new Map<string, { entries: DirectoryEntry[]; timestamp: number }>();
const clientReportsCache = new Map<number, { customers: FormattedCustomer[]; reports: LabReport[]; receipts: Document[]; timestamp: number }>();

export const clearDirectoryCache = () => {
    directoryCache.clear();
    clientReportsCache.clear();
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

const formatClientDateTime = (raw?: string): string => {
    if (!raw) return 'N/A';
    const pipeParts = raw.split(' | ').map(s => s.trim()).filter(Boolean);
    let datePart = pipeParts[0] || '';
    let timePart = pipeParts[1] && !pipeParts[1].startsWith('UTC') ? pipeParts[1] : '';
    if (!timePart && datePart.includes(' ')) {
        const spaceParts = datePart.split(' ').filter(Boolean);
        datePart = spaceParts[0] || '';
        timePart = spaceParts[1] || '';
    }
    if (!timePart) return datePart || raw;
    const tMatch = timePart.match(/^(\d{1,2}):(\d{2})/);
    if (!tMatch) return `${datePart} • ${timePart}`;
    let h = parseInt(tMatch[1], 10);
    const m = tMatch[2];
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${datePart} • ${String(h).padStart(2, '0')}:${m} ${ampm}`;
};

const ViewDirectory: React.FC = () => {
    const { user } = useAuth();
    const location = useLocation();
    const isClient = user?.role === 'CLIENT';
    const isAdmin = user?.role === 'ADMIN';

    const urlSearchQuery = useMemo(() => new URLSearchParams(location.search).get('q') || '', [location.search]);

    // Default date range: All Dates when opened with ?q=... filter, else Last 7 Days
    const initialRange = useMemo(() => getPresetRange(urlSearchQuery ? 'all' : '7d'), [urlSearchQuery]);
    const [fromDate, setFromDate] = useState<string>(initialRange.from);
    const [toDate, setToDate] = useState<string>(initialRange.to);
    const [activePreset, setActivePreset] = useState<'today' | '7d' | 'month' | 'all' | 'custom'>(urlSearchQuery ? 'all' : '7d');

    const [entries, setEntries] = useState<DirectoryEntry[]>([]);
    const [clientCustomers, setClientCustomers] = useState<FormattedCustomer[]>([]);
    const [clientReports, setClientReports] = useState<LabReport[]>([]);
    const [clientReceipts, setClientReceipts] = useState<Document[]>([]);
    const [fromCache, setFromCache] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState(urlSearchQuery);

    useEffect(() => {
        if (urlSearchQuery) {
            setSearchTerm(urlSearchQuery);
            setActivePreset('all');
            setFromDate('');
            setToDate('');
        }
    }, [urlSearchQuery]);

    // Modal state for Patient Details, Billing & Reports Upload/View
    const [selectedEntry, setSelectedEntry] = useState<DirectoryEntry | null>(null);
    const [modalReports, setModalReports] = useState<LabReport[]>([]);
    const [isOpenModal, setIsOpenModal] = useState(false);
    const [isBillingDropdownOpen, setIsBillingDropdownOpen] = useState(false);
    const [receiptDetailsCache, setReceiptDetailsCache] = useState<Record<number, { receipt: Receipt; items: any[] }>>({});
    const [isLoadingDetails, setIsLoadingDetails] = useState(false);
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
                const cached = !bypassCache ? clientReportsCache.get(user.id) : undefined;
                if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
                    setClientCustomers(cached.customers);
                    setClientReports(cached.reports);
                    setClientReceipts(cached.receipts);
                    setFromCache(true);
                    setIsLoading(false);
                    return;
                }
                const [custs, reps, rcpts] = await Promise.all([
                    apiService.getAllCustomers(),
                    apiService.getReportsClient(),
                    apiService.getReceipts()
                ]);
                clientReportsCache.set(user.id, { customers: custs, reports: reps, receipts: rcpts, timestamp: Date.now() });
                setClientCustomers(custs);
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

    // Client View Reports helpers (strictly 1 row per customer)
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

    const clientReportsByCustomerId = useMemo(() => {
        const map: Record<number, LabReport[]> = {};
        clientReports.forEach(rep => {
            if (rep.customer_id) {
                if (!map[rep.customer_id]) map[rep.customer_id] = [];
                map[rep.customer_id].push(rep);
            }
        });
        return map;
    }, [clientReports]);

    const filteredClientCustomerRows = useMemo(() => {
        const q = searchTerm.toLowerCase().trim();
        const parseDDMMYYYY = (str?: string): string => {
            if (!str) return '';
            const raw = str.split(' | ')[0].split(' ')[0];
            const parts = raw.split('/');
            if (parts.length !== 3) return '';
            return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
        };

        // Build 1 entry per customer (merging customer list + any reports whose customer might be absent)
        const custMap = new Map<number, DirectoryEntry>();
        for (const c of clientCustomers) {
            const custReps = clientReportsByCustomerId[c.id] || [];
            const custRcpts = clientReceiptsByCustomerId[c.id] || [];
            const latestRcpt = custRcpts[0];
            const latestRep = custReps[0];
            custMap.set(c.id, {
                row_key: `cust-${c.id}`,
                receipt_id: latestRcpt?.id || null,
                display_doc_id: latestRcpt?.display_doc_id || null,
                display_date: formatClientDateTime(latestRep ? latestRep.uploaded_at : (latestRcpt?.display_date || c.display_created_at)),
                receipt_amount_final: latestRcpt?.amount_final ?? null,
                display_amount: latestRcpt?.display_amount || null,
                total_mrp: latestRcpt?.total_mrp ?? null,
                b2b_cost: latestRcpt?.b2b_cost ?? null,
                num_tests: latestRcpt?.num_tests || 0,
                referred_by: latestRcpt?.referred_by,
                lab_name: latestRcpt?.lab_name || 'N/A',
                customer_id: c.id,
                display_customer_id: c.display_id,
                customer_name: c.prefix ? `${c.prefix} ${c.name}` : c.name,
                mobile: c.mobile,
                email: c.email,
                dob_formatted: c.dob_formatted,
                display_age: c.display_age,
                gender: c.gender,
                display_created_at: c.display_created_at,
                reports: custReps,
                report_count: custReps.length,
                unread_report_count: custReps.filter(r => !r.is_read).length
            });
        }
        // Fallback if any report references a customer not returned in clientCustomers
        for (const rep of clientReports) {
            if (rep.customer_id && !custMap.has(rep.customer_id)) {
                const custReps = clientReportsByCustomerId[rep.customer_id] || [rep];
                const custRcpts = clientReceiptsByCustomerId[rep.customer_id] || [];
                const latestRcpt = custRcpts[0];
                custMap.set(rep.customer_id, {
                    row_key: `cust-${rep.customer_id}`,
                    receipt_id: latestRcpt?.id || null,
                    display_doc_id: latestRcpt?.display_doc_id || null,
                    display_date: formatClientDateTime(rep.uploaded_at || latestRcpt?.display_date),
                    receipt_amount_final: latestRcpt?.amount_final ?? null,
                    display_amount: latestRcpt?.display_amount || null,
                    total_mrp: latestRcpt?.total_mrp ?? null,
                    b2b_cost: latestRcpt?.b2b_cost ?? null,
                    num_tests: latestRcpt?.num_tests || 0,
                    lab_name: latestRcpt?.lab_name || 'N/A',
                    customer_id: rep.customer_id,
                    display_customer_id: `CUST-${String(rep.customer_id).padStart(10, '0')}`,
                    customer_name: rep.customer_name,
                    dob_formatted: 'N/A',
                    display_age: 'N/A',
                    display_created_at: (rep.uploaded_at || '').split(' | ')[0],
                    reports: custReps,
                    report_count: custReps.length,
                    unread_report_count: custReps.filter(r => !r.is_read).length
                });
            }
        }

        let rows = Array.from(custMap.values());

        if (fromDate || toDate) {
            rows = rows.filter(row => {
                const candidateDates: string[] = [];
                (row.reports || []).forEach(rep => {
                    const iso = parseDDMMYYYY(rep.uploaded_at);
                    if (iso) candidateDates.push(iso);
                });
                const custIso = parseDDMMYYYY(row.display_created_at);
                if (custIso) candidateDates.push(custIso);
                (clientReceiptsByCustomerId[row.customer_id] || []).forEach(rcpt => {
                    const rIso = parseDDMMYYYY(rcpt.display_date);
                    if (rIso) candidateDates.push(rIso);
                });
                if (candidateDates.length === 0) return true;
                return candidateDates.some(iso => (!fromDate || iso >= fromDate) && (!toDate || iso <= toDate));
            });
        }

        if (q) {
            rows = rows.filter(row =>
                row.customer_name.toLowerCase().includes(q) ||
                row.display_customer_id.toLowerCase().includes(q) ||
                (row.mobile || '').toLowerCase().includes(q) ||
                (clientReceiptsByCustomerId[row.customer_id] || []).some(rcpt => (rcpt.display_doc_id || '').toLowerCase().includes(q)) ||
                (row.reports || []).some(rep => (rep.category || '').toLowerCase().includes(q))
            );
        }

        rows.sort((a, b) => {
            if (a.unread_report_count > 0 && b.unread_report_count === 0) return -1;
            if (a.unread_report_count === 0 && b.unread_report_count > 0) return 1;
            return b.customer_id - a.customer_id;
        });
        return rows;
    }, [clientCustomers, clientReports, clientReportsByCustomerId, clientReceiptsByCustomerId, searchTerm, fromDate, toDate]);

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
                clearDirectoryCache();
                setClientReports(prev => prev.map(r => r.id === report.id ? { ...r, is_read: true } : r));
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
                clearDirectoryCache();
                setClientReports(prev => prev.map(r => r.id === report.id ? { ...r, is_read: true } : r));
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
        setIsBillingDropdownOpen(false);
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
        if (isClient) {
            return (clientReceiptsByCustomerId[selectedEntry.customer_id] || []).map(r => ({
                row_key: `rcpt-${r.id}`,
                receipt_id: r.id,
                display_doc_id: r.display_doc_id,
                display_date: (r.display_date || '').split(' ')[0],
                receipt_amount_final: r.amount_final ?? null,
                display_amount: r.display_amount,
                total_mrp: r.total_mrp ?? null,
                b2b_cost: r.b2b_cost ?? null,
                num_tests: r.num_tests || 0,
                referred_by: r.referred_by,
                lab_name: r.lab_name || 'N/A',
                customer_id: selectedEntry.customer_id,
                display_customer_id: selectedEntry.display_customer_id,
                customer_name: selectedEntry.customer_name,
                dob_formatted: selectedEntry.dob_formatted,
                display_age: selectedEntry.display_age,
                display_created_at: selectedEntry.display_created_at,
                report_count: 0,
                unread_report_count: 0
            } as DirectoryEntry));
        }
        return entries.filter(e => e.customer_id === selectedEntry.customer_id && e.receipt_id !== null);
    }, [entries, selectedEntry, isClient, clientReceiptsByCustomerId]);

    const modalBillingTotals = useMemo(() => {
        let totalTests = 0;
        let totalMrp = 0;
        let totalB2b = 0;
        for (const rcpt of selectedCustomerEntries) {
            const detail = rcpt.receipt_id ? receiptDetailsCache[rcpt.receipt_id] : undefined;
            if (detail) {
                totalTests += detail.items?.length ?? (rcpt.num_tests || 0);
                totalMrp += Number(detail.receipt?.total_mrp ?? rcpt.total_mrp ?? 0);
                totalB2b += Number(detail.receipt?.b2b_cost ?? rcpt.b2b_cost ?? rcpt.receipt_amount_final ?? 0);
            } else {
                totalTests += rcpt.num_tests || 0;
                totalMrp += Number(rcpt.total_mrp ?? 0);
                totalB2b += Number(rcpt.b2b_cost ?? rcpt.receipt_amount_final ?? 0);
            }
        }
        return { totalTests, totalMrp, totalB2b };
    }, [selectedCustomerEntries, receiptDetailsCache]);

    const handleToggleBillingDropdown = async () => {
        const nextOpen = !isBillingDropdownOpen;
        setIsBillingDropdownOpen(nextOpen);
        if (!nextOpen) return;

        const missingIds = selectedCustomerEntries
            .map(r => r.receipt_id)
            .filter((id): id is number => Boolean(id) && !receiptDetailsCache[id!]);

        if (missingIds.length === 0) return;
        setIsLoadingDetails(true);
        try {
            const results = await Promise.all(
                missingIds.map(async id => {
                    const res = await apiService.getReceiptById(id);
                    return [id, { receipt: res.receipt, items: res.items || [] }] as const;
                })
            );
            setReceiptDetailsCache(prev => {
                const updated = { ...prev };
                results.forEach(([id, data]) => { updated[id] = data; });
                return updated;
            });
        } catch (err) {
            console.error('Failed to load order breakdown:', err);
        } finally {
            setIsLoadingDetails(false);
        }
    };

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
            setIsOpenModal(false);
            clearDirectoryCache();
            await loadDirectory(true);
        } catch (err) {
            alert(`Action failed: ${err}`);
        }
    };

    const [pendingCustomer, setPendingCustomer] = useState<DirectoryEntry | null>(null);

    const handleDeleteCustomer = async () => {
        if (!pendingCustomer) return;
        try {
            await apiService.deleteCustomer(pendingCustomer.customer_id);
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
                        <button
                            type="button"
                            onClick={() => loadDirectory(true)}
                            className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-blue-50 hover:text-blue-600 text-slate-600 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                            title="Force live reload bypassing cache"
                        >
                            <i className={`fa-solid fa-rotate ${isLoading ? 'fa-spin' : ''}`}></i>
                            <span>{fromCache ? 'Cached' : 'Live'}</span>
                        </button>
                    </div>

                    <div className="search-container w-full lg:w-80 bg-white shadow-sm">
                        <i className="fa-solid fa-magnifying-glass text-gray-700 text-xs mr-2"></i>
                        <input
                            type="search"
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                            placeholder={isClient ? 'Search by Receipt, Patient, Category, Date...' : 'Search Receipt, Patient, ID, Mobile...'}
                            className="search-input"
                        />
                    </div>
                </div>

                {/* CLIENT VIEW: View Reports (1 entry per customer, click opens 4-category modal) */}
                {isClient ? (
                    <fieldset className="border-2 border-gray-300 p-4 md:p-6 rounded-xl min-w-0">
                        <legend className="px-3 flex items-center gap-2">
                            <div className="w-7 h-7 rounded bg-gray-800 flex items-center justify-center text-white shadow-sm">
                                <i className="fa-solid fa-file-medical text-xs"></i>
                            </div>
                            <span className="text-base md:text-lg font-bold text-gray-800 uppercase tracking-tight">My Lab Reports ({filteredClientCustomerRows.length})</span>
                        </legend>

                        <div className="overflow-x-auto rounded-lg border border-gray-200">
                            <table className="w-full min-w-[700px] bg-white divide-y divide-gray-200">
                                <thead className="bg-gray-50">
                                    <tr>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Patient Details</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Date/Time</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Receipt Ref ID</th>
                                        <th className="py-3 px-4 text-left text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Lab Name</th>
                                        <th className="py-3 px-4 text-right text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-300">Reports</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100 text-sm">
                                    {isLoading ? (
                                        <tr><td colSpan={5} className="text-center py-12 text-gray-400 italic text-sm">Synchronizing your reports...</td></tr>
                                    ) : filteredClientCustomerRows.length === 0 ? (
                                        <tr><td colSpan={5} className="text-center py-12 text-gray-400 italic text-sm">No patients / reports found.</td></tr>
                                    ) : (
                                        filteredClientCustomerRows.map(row => {
                                            const hasUnseen = row.unread_report_count > 0;
                                            return (
                                                <tr
                                                    key={row.row_key}
                                                    onClick={() => handleOpenEntryModal(row)}
                                                    className={`border-b cursor-pointer transition-all ${
                                                        hasUnseen
                                                            ? 'bg-rose-50/90 hover:bg-rose-100/90 border-rose-200 shadow-[inset_4px_0_0_0_#e11d48,0_0_16px_rgba(244,63,94,0.22)]'
                                                            : 'hover:bg-slate-50 border-slate-100'
                                                    }`}
                                                >
                                                    <td className="py-3 px-4">
                                                        <div className="flex items-center gap-2">
                                                            <span className="font-bold text-gray-800 text-sm">{row.customer_name}</span>
                                                            {hasUnseen && (
                                                                <span
                                                                    className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-red-600 text-white font-extrabold text-[9px] shrink-0 animate-pulse"
                                                                    title="Unread Report"
                                                                >
                                                                    !
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="text-[10px] text-gray-400 font-mono italic">
                                                            {row.display_customer_id}
                                                        </div>
                                                    </td>
                                                    <td className="py-3 px-4 whitespace-nowrap">
                                                        {(() => {
                                                            const [d, t] = (row.display_date || '').split(' • ');
                                                            return (
                                                                <>
                                                                    <div className="text-xs font-semibold text-gray-700">{d || row.display_date}</div>
                                                                    {t && <div className="text-xs font-mono font-semibold text-gray-500 mt-0.5">{t}</div>}
                                                                </>
                                                            );
                                                        })()}
                                                    </td>
                                                    <td className="py-3 px-4 whitespace-nowrap">
                                                        {row.display_doc_id ? (
                                                            <span className="font-mono text-xs font-bold text-indigo-600">{row.display_doc_id}</span>
                                                        ) : (
                                                            <span className="text-xs text-gray-400 font-mono italic">N/A</span>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        {row.lab_name && row.lab_name !== 'N/A' ? (
                                                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-700 border border-slate-200">
                                                                {row.lab_name}
                                                            </span>
                                                        ) : (
                                                            <span className="text-xs text-gray-400 font-mono italic">N/A</span>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4 text-right">
                                                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border ${
                                                            hasUnseen
                                                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                                                : row.report_count > 0
                                                                    ? 'bg-indigo-50 text-indigo-700 border-indigo-100'
                                                                    : 'bg-slate-50 text-slate-400 border-slate-200'
                                                        }`}>
                                                            <i className={`fa-solid ${isReportViewBlocked ? 'fa-lock' : 'fa-file-medical'} text-[10px]`}></i>
                                                            <span>{row.report_count} File{row.report_count === 1 ? '' : 's'}</span>
                                                        </span>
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
                                                                    {entry.receipt_id != null && (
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
                                                                    )}
                                                                    <button
                                                                        onClick={() => setPendingCustomer(entry)}
                                                                        className="w-8 h-8 inline-flex items-center justify-center bg-red-50 text-red-500 hover:bg-red-600 hover:text-white rounded border border-red-100 transition-all shadow-sm"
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
                                <p className="text-[10px] text-slate-400 font-mono italic uppercase tracking-wider mb-0.5">{selectedEntry.display_customer_id}</p>
                                <h4 className="text-lg font-extrabold text-slate-800">{selectedEntry.customer_name}</h4>

                                <div className="mt-3.5 bg-slate-50 p-3.5 rounded-xl border border-slate-100 max-w-md mx-auto space-y-2">
                                    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm font-extrabold text-slate-800">
                                        <div className="flex items-center gap-1.5">
                                            <i className={`fa-solid ${selectedEntry.gender === 'Male' ? 'fa-mars text-blue-500' : 'fa-venus text-pink-500'} text-sm`}></i>
                                            <span>{selectedEntry.gender || 'NA'}</span>
                                        </div>
                                        <span className="text-slate-300">•</span>
                                        <div className="flex items-center gap-1.5">
                                            <i className="fa-solid fa-calendar text-slate-400 text-xs"></i>
                                            <span>
                                                {selectedEntry.dob_formatted !== 'N/A'
                                                    ? selectedEntry.dob_formatted
                                                    : ((selectedEntry.display_age || 'NA')
                                                        .replace(/\b0+[MD]\b/gi, '')
                                                        .replace(/\b(\d+)\s*Y\b/gi, (_, n) => `${n} ${Number(n) === 1 ? 'Year' : 'Years'}`)
                                                        .replace(/\s+/g, ' ')
                                                        .trim() || selectedEntry.display_age)}
                                            </span>
                                        </div>
                                    </div>
                                    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs font-bold text-slate-600 pt-2 border-t border-slate-200/70">
                                        <div className="flex items-center gap-1.5"><i className="fa-solid fa-phone text-slate-400 text-[10px]"></i><span>{selectedEntry.mobile || 'NA'}</span></div>
                                        <div className="flex items-center gap-1.5"><i className="fa-solid fa-user-doctor text-indigo-500 text-[10px]"></i><span>Dr: <span className="text-slate-800">{selectedEntry.referred_by || selectedCustomerEntries[0]?.referred_by || 'Self'}</span></span></div>
                                    </div>
                                </div>
                            </div>

                            {/* Collapsible Order & Tests Dropdown */}
                            {selectedCustomerEntries.length > 0 && (
                                <div className="mt-4 border border-slate-200 rounded-xl overflow-hidden bg-slate-50/70">
                                    <button
                                        type="button"
                                        onClick={handleToggleBillingDropdown}
                                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-slate-100/80 transition-colors cursor-pointer text-left"
                                    >
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span className="w-6 h-6 rounded-lg bg-indigo-100 text-indigo-600 flex items-center justify-center shrink-0">
                                                <i className="fa-solid fa-flask-vial text-[11px]"></i>
                                            </span>
                                            <span className="text-xs font-extrabold text-slate-700 uppercase tracking-wider truncate">Order &amp; Test Details</span>
                                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white border border-slate-200 text-slate-600 shrink-0">
                                                {modalBillingTotals.totalTests} Test{modalBillingTotals.totalTests === 1 ? '' : 's'}
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-2.5 shrink-0">
                                            <span className="hidden sm:inline text-[11px] font-bold text-slate-500">
                                                MRP <span className="text-slate-700">₹{modalBillingTotals.totalMrp.toLocaleString('en-IN')}</span> • B2B <span className="text-indigo-700">₹{modalBillingTotals.totalB2b.toLocaleString('en-IN')}</span>
                                            </span>
                                            <i className={`fa-solid fa-chevron-down text-xs text-slate-400 transition-transform duration-200 ${isBillingDropdownOpen ? 'rotate-180 text-indigo-600' : ''}`}></i>
                                        </div>
                                    </button>

                                    {isBillingDropdownOpen && (
                                        <div className="border-t border-slate-200 bg-white p-3.5 space-y-3">
                                            <div className="grid grid-cols-3 gap-2">
                                                <div className="bg-slate-50 border border-slate-100 rounded-lg p-2 text-center">
                                                    <div className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Tests Done</div>
                                                    <div className="text-sm font-black text-slate-800 mt-0.5">{modalBillingTotals.totalTests}</div>
                                                </div>
                                                <div className="bg-emerald-50/60 border border-emerald-100 rounded-lg p-2 text-center">
                                                    <div className="text-[9px] font-bold text-emerald-700 uppercase tracking-wider">Total MRP</div>
                                                    <div className="text-sm font-black text-emerald-800 mt-0.5">₹{modalBillingTotals.totalMrp.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</div>
                                                </div>
                                                <div className="bg-indigo-50/60 border border-indigo-100 rounded-lg p-2 text-center">
                                                    <div className="text-[9px] font-bold text-indigo-700 uppercase tracking-wider">Total B2B</div>
                                                    <div className="text-sm font-black text-indigo-800 mt-0.5">₹{modalBillingTotals.totalB2b.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</div>
                                                </div>
                                            </div>

                                            {isLoadingDetails ? (
                                                <div className="py-4 text-center text-xs font-bold text-slate-400 flex items-center justify-center gap-2">
                                                    <i className="fa-solid fa-spinner fa-spin text-indigo-500"></i>
                                                    <span>Loading test breakdown...</span>
                                                </div>
                                            ) : (
                                                <div className="space-y-2.5 max-h-56 overflow-y-auto pr-0.5">
                                                    {selectedCustomerEntries.map(rcpt => {
                                                        const detail = rcpt.receipt_id ? receiptDetailsCache[rcpt.receipt_id] : undefined;
                                                        const items = detail?.items || [];
                                                        return (
                                                            <div key={rcpt.row_key} className="border border-slate-100 rounded-lg overflow-hidden">
                                                                <div className="bg-slate-50 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] border-b border-slate-100">
                                                                    <div className="font-bold text-slate-700 flex items-center gap-1.5">
                                                                        <span className="font-mono text-indigo-600">{rcpt.display_doc_id}</span>
                                                                        {rcpt.lab_name && rcpt.lab_name !== 'N/A' && (
                                                                            <span className="text-slate-400 uppercase">• {rcpt.lab_name}</span>
                                                                        )}
                                                                    </div>
                                                                    <span className="text-slate-400 font-mono">{rcpt.display_date}</span>
                                                                </div>
                                                                {items.length > 0 ? (
                                                                    <table className="w-full text-xs">
                                                                        <thead className="bg-white text-[9px] uppercase tracking-wider text-slate-400 border-b border-slate-100">
                                                                            <tr>
                                                                                <th className="py-1.5 px-2.5 text-left font-bold w-7">#</th>
                                                                                <th className="py-1.5 px-2 text-left font-bold">Test / Package</th>
                                                                                <th className="py-1.5 px-2 text-right font-bold">MRP</th>
                                                                                <th className="py-1.5 px-2.5 text-right font-bold">B2B</th>
                                                                            </tr>
                                                                        </thead>
                                                                        <tbody className="divide-y divide-slate-100">
                                                                            {items.map((item: any, idx: number) => (
                                                                                <tr key={item.id || idx} className="hover:bg-slate-50/70">
                                                                                    <td className="py-1.5 px-2.5 text-slate-400 font-mono text-[10px]">{idx + 1}</td>
                                                                                    <td className="py-1.5 px-2 font-semibold text-slate-700 text-[11px]">{item.package_name}</td>
                                                                                    <td className="py-1.5 px-2 text-right font-mono text-[11px] text-slate-600">₹{Number(item.mrp || 0).toFixed(2)}</td>
                                                                                    <td className="py-1.5 px-2.5 text-right font-mono font-bold text-[11px] text-indigo-700">₹{Number(item.b2b_price || 0).toFixed(2)}</td>
                                                                                </tr>
                                                                            ))}
                                                                        </tbody>
                                                                    </table>
                                                                ) : (
                                                                    <div className="p-2.5 text-[11px] text-slate-400 italic text-center">No test items found.</div>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )}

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

                                        const pastelColors = {
                                            indigo: isReportViewBlocked ? 'bg-slate-50 border-slate-200 text-slate-500' : 'bg-indigo-50 border-indigo-200 text-indigo-900 hover:bg-indigo-100/70 shadow-sm',
                                            amber: isReportViewBlocked ? 'bg-slate-50 border-slate-200 text-slate-500' : 'bg-amber-50 border-amber-200 text-amber-900 hover:bg-amber-100/70 shadow-sm',
                                            emerald: isReportViewBlocked ? 'bg-slate-50 border-slate-200 text-slate-500' : 'bg-emerald-50 border-emerald-200 text-emerald-900 hover:bg-emerald-100/70 shadow-sm',
                                            slate: isReportViewBlocked ? 'bg-slate-50 border-slate-200 text-slate-500' : 'bg-slate-100/90 border-slate-200 text-slate-800 hover:bg-slate-200/80 shadow-sm'
                                        }[cat.color];

                                        const iconColor = {
                                            indigo: isReportViewBlocked ? 'text-slate-400' : 'text-indigo-600',
                                            amber: isReportViewBlocked ? 'text-slate-400' : 'text-amber-600',
                                            emerald: isReportViewBlocked ? 'text-slate-400' : 'text-emerald-600',
                                            slate: isReportViewBlocked ? 'text-slate-400' : 'text-slate-600'
                                        }[cat.color];

                                        return (
                                            <div
                                                key={cat.id}
                                                onDragOver={(e) => { if (isAdmin) e.preventDefault(); }}
                                                onDrop={(e) => { if (isAdmin) handleModalDrop(e, cat.id); }}
                                                onClick={() => handleViewReport(files[0])}
                                                className={`border rounded-2xl p-3 sm:p-4 transition-all text-center space-y-2 flex flex-col items-center justify-center min-h-[120px] ${pastelColors} cursor-pointer`}
                                            >
                                                <div className="relative w-full flex items-center justify-center">
                                                    <div className={`w-9 h-9 rounded-full bg-white shadow-sm flex items-center justify-center ${iconColor}`}>
                                                        <i className={`fa-solid ${cat.icon} text-sm`}></i>
                                                    </div>
                                                    {isAdmin && (
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                handleTriggerCategoryUpload(cat.id);
                                                            }}
                                                            disabled={isUploading}
                                                            className="absolute right-0 top-0 px-2 py-0.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[9px] font-black uppercase flex items-center gap-1 cursor-pointer"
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
                                                        isClient ? (
                                                            <div key={report.id} className="relative bg-white/95 p-1.5 sm:p-2 rounded-xl border border-white/70 shadow-sm">
                                                                {!report.is_read && (
                                                                    <span className="absolute -top-1.5 -left-1.5 inline-flex items-center justify-center w-5 h-5 rounded-full bg-red-600 text-white font-extrabold text-[10px] shadow-sm border border-white animate-pulse z-10" title="Unread Report">!</span>
                                                                )}
                                                                <div className="grid grid-cols-2 gap-1.5 sm:gap-2 w-full">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleViewReport(report)}
                                                                        className={`h-11 sm:h-12 px-1.5 flex items-center justify-center gap-1 sm:gap-1.5 rounded-lg border text-[11px] sm:text-xs font-bold transition-all cursor-pointer min-w-0 ${
                                                                            isReportViewBlocked
                                                                                ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                                                                                : 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-600 hover:text-white active:scale-95'
                                                                        }`}
                                                                        title={isReportViewBlocked ? 'Viewing Locked' : 'View PDF'}
                                                                    >
                                                                        <i className={`fa-solid ${isReportViewBlocked ? 'fa-lock' : 'fa-eye'} text-sm sm:text-base shrink-0`}></i>
                                                                        <span className="hidden sm:inline truncate">View</span>
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleDownloadReport(report)}
                                                                        className={`h-11 sm:h-12 px-1.5 flex items-center justify-center gap-1 sm:gap-1.5 rounded-lg border text-[11px] sm:text-xs font-bold transition-all cursor-pointer min-w-0 ${
                                                                            isReportViewBlocked
                                                                                ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                                                                                : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-600 hover:text-white active:scale-95'
                                                                        }`}
                                                                        title={isReportViewBlocked ? 'Download Locked' : 'Download PDF'}
                                                                    >
                                                                        <i className={`fa-solid ${isReportViewBlocked ? 'fa-lock' : 'fa-download'} text-sm sm:text-base shrink-0`}></i>
                                                                        <span className="hidden sm:inline truncate">Download</span>
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        ) : (
                                                            <div key={report.id} className="bg-white p-1.5 rounded-lg text-[10px] text-slate-800 font-bold flex items-center justify-between gap-1 shadow-sm">
                                                                <div className="truncate flex items-center gap-1">
                                                                    <span className="truncate">{report.uploaded_at.split(' | ')[0]}</span>
                                                                </div>
                                                                <div className="flex gap-1 shrink-0">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleViewReport(report)}
                                                                        className="w-5 h-5 flex items-center justify-center rounded bg-slate-50 hover:bg-indigo-600 hover:text-white cursor-pointer"
                                                                        title="View PDF"
                                                                    >
                                                                        <i className="fa-solid fa-eye text-[8px]"></i>
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleDownloadReport(report)}
                                                                        className="w-5 h-5 flex items-center justify-center rounded bg-slate-50 hover:bg-green-600 hover:text-white cursor-pointer"
                                                                        title="Download PDF"
                                                                    >
                                                                        <i className="fa-solid fa-download text-[8px]"></i>
                                                                    </button>
                                                                    {isAdmin && (
                                                                        <button type="button" onClick={() => handleDeleteModalReport(report.id)} className="w-5 h-5 flex items-center justify-center rounded bg-slate-50 hover:bg-red-600 hover:text-white text-slate-400 cursor-pointer" title="Delete Report">
                                                                            <i className="fa-solid fa-trash-can text-[8px]"></i>
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        )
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
                                                    {!isClient && (
                                                        <Link to={`/receipt/${rcpt.receipt_id}`} className="w-7 h-7 flex items-center justify-center bg-white hover:bg-indigo-600 hover:text-white text-slate-400 rounded-lg border border-slate-200" title="View Receipt">
                                                            <i className="fa-solid fa-file-pdf text-[11px]"></i>
                                                        </Link>
                                                    )}
                                                    {isAdmin && (
                                                        <Link to={`/admin/receipts/edit/${rcpt.receipt_id}`} className="w-7 h-7 flex items-center justify-center bg-white hover:bg-yellow-500 hover:text-white text-slate-400 rounded-lg border border-slate-200" title="Edit Receipt">
                                                            <i className="fa-solid fa-pen text-[10px]"></i>
                                                        </Link>
                                                    )}
                                                    {isAdmin && rcpt.receipt_id != null && (
                                                        <button type="button" title="Delete / Revert Receipt"
                                                            onClick={() => {
                                                                setPendingReceiptId(rcpt.receipt_id);
                                                                setIsChoiceModalOpen(true);
                                                            }}
                                                            className="w-7 h-7 flex items-center justify-center bg-red-50 text-red-600 hover:bg-red-600 hover:text-white rounded-lg border border-red-100">
                                                            <i className="fa-solid fa-trash-can text-[10px]"></i>
                                                        </button>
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

            {pendingCustomer && (
                <ChoiceModal
                    isOpen
                    onClose={() => setPendingCustomer(null)}
                    title="Delete Customer"
                    message={`Remove ${pendingCustomer.customer_name} from the directory? All receipt and ledger history will be preserved.`}
                    deleteLabel="Delete Customer"
                    onDelete={handleDeleteCustomer}
                />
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
