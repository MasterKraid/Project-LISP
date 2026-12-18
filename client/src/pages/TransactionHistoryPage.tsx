import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import { useAuth } from '../context/AuthContext';
import { apiService } from '../services/api';
import { Transaction } from '../types';

const TransactionHistoryPage: React.FC = () => {
    const { user, refreshUser } = useAuth();
    const [transactions, setTransactions] = useState<Transaction[]>([]);
    const [isLoading, setIsLoading] = useState(true);

    const [filterMode, setFilterMode] = useState<'ALL' | 'DEBITS' | 'CREDITS'>('ALL');

    useEffect(() => {
        refreshUser?.();
    }, []);

    useEffect(() => {
        if (user) {
            apiService.getTransactionsForUser()
                .then(setTransactions)
                .catch(err => console.error("Failed to fetch transactions", err))
                .finally(() => setIsLoading(false));
        }
    }, [user?.id]);

    const groupedTransactions = useMemo(() => {
        const groups: { [key: string]: Transaction[] } = {};
        const filtered = transactions.filter(tx => {
            if (filterMode === 'DEBITS' && tx.amount_deducted <= 0) return false;
            if (filterMode === 'CREDITS' && tx.amount_deducted >= 0) return false;
            return true;
        });

        filtered.forEach(tx => {
            const date = tx.date.split(' | ')[0]; // Group by DD/MM/YYYY
            if (!groups[date]) {
                groups[date] = [];
            }
            groups[date].push(tx);
        });
        return groups;
    }, [transactions, filterMode]);

    const getTransactionTitle = (tx: Transaction) => {
        switch (tx.type) {
            case 'RECEIPT_DEDUCTION':
                return `Amount Deducted for ${tx.customer_name || 'customer'}`;
            case 'ADMIN_CREDIT': return 'Amount Added by Admin';
            case 'ADMIN_DEBIT': return 'Amount Deducted by Admin';
            case 'SETTLEMENT': return 'Wallet Settled by Admin';
            default: return 'Transaction';
        }
    };

    const parseAndFormatDate = (dateStr: string) => {
        const parts = dateStr.split('/');
        if (parts.length === 3) {
            const date = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`);
            if (!isNaN(date.getTime())) {
                const day = String(date.getDate()).padStart(2, '0');
                const month = date.toLocaleString('en-US', { month: 'short' });
                const year = date.getFullYear();
                return `${day}-${month}-${year}`;
            }
        }
        return dateStr;
    };

    const formatTime12h = (timeStr?: string) => {
        if (!timeStr) return '';
        const clean = timeStr.trim();
        const [hStr, mStr] = clean.split(':');
        const h = parseInt(hStr, 10);
        if (isNaN(h)) return clean;
        const period = h >= 12 ? 'PM' : 'AM';
        const h12 = h % 12 || 12;
        return `${h12}:${(mStr || '00').padStart(2, '0')} ${period}`;
    };

    const getReceiptIdLabel = (tx: Transaction) => {
        if (tx.receipt_id) {
            return `RCPT-${String(tx.receipt_id).padStart(6, '0')}`;
        }
        return tx.notes || '';
    };

    const isPositiveBalance = (user?.wallet_balance ?? 0) > 0;

    return (
        <div className="p-4 sm:p-8 max-w-4xl mx-auto">
            <div className="bg-white p-6 sm:p-8 rounded-xl shadow-lg">
                <PageHeader title="Transaction History" showActingAs={false} />

                {user && (
                    <div className={`p-4 rounded-lg mb-6 text-center border ${
                        isPositiveBalance
                            ? 'bg-green-50 border-green-200 text-green-700'
                            : 'bg-red-50 border-red-200 text-red-700'
                    }`}>
                        <p className={`text-sm font-semibold ${isPositiveBalance ? 'text-green-700' : 'text-red-700'}`}>
                            Current Wallet Balance
                        </p>
                        <p className={`text-3xl font-bold ${isPositiveBalance ? 'text-green-700' : 'text-red-700'}`}>
                            ₹{user.wallet_balance.toFixed(2)}
                        </p>
                    </div>
                )}

                <div className="bg-slate-50 border border-slate-200 p-3.5 sm:p-4 rounded-xl mb-6 flex flex-wrap items-center gap-4">
                    <label
                        htmlFor="txShowDebitsCheckbox"
                        className={`flex items-center gap-2 cursor-pointer select-none px-3 py-1.5 rounded-lg border transition-all ${
                            filterMode === 'DEBITS'
                                ? 'bg-green-100 border-green-400 ring-1 ring-green-400'
                                : 'bg-green-50 border-green-200 hover:bg-green-100'
                        }`}
                    >
                        <input
                            type="checkbox"
                            id="txShowDebitsCheckbox"
                            checked={filterMode === 'DEBITS'}
                            onChange={() => setFilterMode('DEBITS')}
                            className="w-4 h-4 accent-red-600 rounded border-red-400 cursor-pointer"
                        />
                        <span className="text-xs font-bold text-red-600 uppercase tracking-tight">SHOW DEBITS</span>
                    </label>

                    <label
                        htmlFor="txShowCreditsCheckbox"
                        className={`flex items-center gap-2 cursor-pointer select-none px-3 py-1.5 rounded-lg border transition-all ${
                            filterMode === 'CREDITS'
                                ? 'bg-green-200 border-green-500 ring-1 ring-green-500'
                                : 'bg-green-100 border-green-300 hover:bg-green-200'
                        }`}
                    >
                        <input
                            type="checkbox"
                            id="txShowCreditsCheckbox"
                            checked={filterMode === 'CREDITS'}
                            onChange={() => setFilterMode('CREDITS')}
                            className="w-4 h-4 accent-green-600 rounded border-green-500 cursor-pointer"
                        />
                        <span className="text-xs font-bold text-green-700 uppercase tracking-tight">SHOW CREDITS</span>
                    </label>

                    <label
                        htmlFor="txShowAllCheckbox"
                        className={`flex items-center gap-2 cursor-pointer select-none px-3 py-1.5 rounded-lg border transition-all ${
                            filterMode === 'ALL'
                                ? 'bg-blue-100 border-blue-400 ring-1 ring-blue-400'
                                : 'bg-blue-50 border-blue-200 hover:bg-blue-100'
                        }`}
                    >
                        <input
                            type="checkbox"
                            id="txShowAllCheckbox"
                            checked={filterMode === 'ALL'}
                            onChange={() => setFilterMode('ALL')}
                            className="w-4 h-4 accent-blue-600 rounded border-blue-400 cursor-pointer"
                        />
                        <span className="text-xs font-bold text-blue-700 uppercase tracking-tight">SHOW ALL CREDITS AND DEBITS</span>
                    </label>
                </div>

                {isLoading ? (
                    <p>Loading history...</p>
                ) : Object.keys(groupedTransactions).length === 0 ? (
                    <p className="text-center text-gray-500 py-8">No transactions found.</p>
                ) : (
                    <div className="space-y-6">
                        {Object.entries(groupedTransactions).map(([date, txs]) => (
                            <div key={date}>
                                <h3 className="font-semibold text-gray-600 bg-gray-100 px-3 py-1 rounded-full inline-block text-sm mb-3">
                                    {parseAndFormatDate(date)}
                                </h3>
                                <ul className="space-y-3">
                                    {txs.map(tx => {
                                        const [rawDate, rawTime] = (tx.date || '').split(' | ');
                                        const receiptLabel = getReceiptIdLabel(tx);
                                        const computedMrp = tx.mrp ?? (typeof tx.total_profit !== 'undefined' ? tx.amount_deducted + tx.total_profit : undefined);

                                        return (
                                            <li key={tx.id} className="border rounded-lg p-3.5 space-y-2">
                                                <div className="flex justify-between items-start gap-3">
                                                    <div className="space-y-0.5">
                                                        <p className="font-semibold text-gray-800">{getTransactionTitle(tx)}</p>
                                                        {tx.type === 'RECEIPT_DEDUCTION' && receiptLabel ? (
                                                            <p className="text-xs text-gray-600">
                                                                <strong className="font-bold text-gray-800">Receipt</strong> ID: {receiptLabel}
                                                            </p>
                                                        ) : tx.notes ? (
                                                            <p className="text-xs text-gray-600">{tx.notes}</p>
                                                        ) : null}
                                                        <p className="text-xs text-gray-500">{parseAndFormatDate(rawDate)}</p>
                                                        {rawTime && (
                                                            <p className="text-xs text-gray-500">{formatTime12h(rawTime)}</p>
                                                        )}
                                                        {tx.type === 'RECEIPT_DEDUCTION' && tx.receipt_id && (
                                                            <div className="pt-1.5">
                                                                <Link
                                                                    to={`/customers?q=${encodeURIComponent(receiptLabel)}`}
                                                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-50 hover:bg-blue-600 text-blue-700 hover:text-white border border-blue-200 text-[11px] font-bold transition-colors"
                                                                >
                                                                    <i className="fa-solid fa-file-medical text-[10px]"></i>
                                                                    View Report
                                                                </Link>
                                                            </div>
                                                        )}
                                                    </div>
                                                    <div className="text-right shrink-0">
                                                        <p className={`font-bold text-lg ${tx.amount_deducted >= 0 ? 'text-red-600' : 'text-green-600'}`}>
                                                            {tx.amount_deducted >= 0 ? `- ₹${tx.amount_deducted.toFixed(2)}` : `+ ₹${(-tx.amount_deducted).toFixed(2)}`}
                                                        </p>
                                                        {tx.type === 'RECEIPT_DEDUCTION' && typeof computedMrp === 'number' && computedMrp > 0 && (
                                                            <p className="text-xs font-semibold text-green-600">MRP: ₹{computedMrp.toFixed(2)}</p>
                                                        )}
                                                        {tx.balance_snapshot !== undefined && tx.balance_snapshot !== null && (
                                                            <p className="text-xs font-semibold text-gray-500 mt-1">Balance: ₹{Number(tx.balance_snapshot).toFixed(2)}</p>
                                                        )}
                                                    </div>
                                                </div>
                                                {tx.items && tx.items.length > 0 && (
                                                    <details className="text-sm mt-2">
                                                        <summary className="cursor-pointer text-blue-600 font-medium">View Breakdown</summary>
                                                        <div className="mt-2 overflow-x-auto">
                                                            <table className="min-w-full text-xs">
                                                                <thead className="bg-gray-50">
                                                                    <tr>
                                                                        <th className="p-2 text-left font-medium text-gray-600">Test / Package</th>
                                                                        <th className="p-2 text-right font-medium text-gray-600">MRP</th>
                                                                        <th className="p-2 text-right font-medium text-gray-600">B2B</th>
                                                                    </tr>
                                                                </thead>
                                                                <tbody className="divide-y divide-gray-200">
                                                                    {tx.items && Array.isArray(tx.items) && tx.items.map((item, index) => (
                                                                        <tr key={index}>
                                                                            <td className="p-2">{item.name}</td>
                                                                            <td className="p-2 text-right font-mono">₹{item.mrp.toFixed(2)}</td>
                                                                            <td className="p-2 text-right font-mono">₹{item.b2b_price.toFixed(2)}</td>
                                                                        </tr>
                                                                    ))}
                                                                </tbody>
                                                            </table>
                                                        </div>
                                                    </details>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};

export default TransactionHistoryPage;