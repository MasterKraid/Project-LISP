import { createPortal } from 'react-dom';
import React, { useState, useEffect } from 'react';
import { User, AdminSettings } from '../types';
import { apiService } from '../services/api';

interface PaymentDueModalProps {
    isOpen: boolean;
    onClose: () => void;
    client: User | null;
    settings?: AdminSettings | null;
}

const PaymentDueModal: React.FC<PaymentDueModalProps> = ({ isOpen, onClose, client, settings: propSettings }) => {
    const [copied, setCopied] = useState(false);
    const [isSharing, setIsSharing] = useState(false);
    const [loadedSettings, setLoadedSettings] = useState<AdminSettings | null>(null);
    const [customAmount, setCustomAmount] = useState<string>('500');
    const [extraAmount, setExtraAmount] = useState<string>('0');
    const [isMobileUser, setIsMobileUser] = useState<boolean>(() =>
        typeof window !== 'undefined' &&
        (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || window.innerWidth < 768)
    );

    useEffect(() => {
        const handleResize = () => {
            setIsMobileUser(/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || window.innerWidth < 768);
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    useEffect(() => {
        if (isOpen && client) {
            const due = (client.wallet_balance || 0) < 0 ? Math.abs(client.wallet_balance) : 0;
            if (due > 0) {
                setExtraAmount('0');
            } else {
                setCustomAmount('500');
            }
        }
    }, [isOpen, client?.id, client?.wallet_balance]);

    useEffect(() => {
        if (isOpen && !propSettings) {
            apiService.getAdminSettings().then(data => {
                setLoadedSettings(data);
            }).catch(console.error);
        }
    }, [isOpen, propSettings]);

    useEffect(() => {
        if (!isOpen || !client) return;
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = previous; };
    }, [isOpen, client?.id]);

    if (!isOpen || !client) return null;

    const activeSettings = propSettings || loadedSettings;
    const clientBalance = client.wallet_balance || 0;
    const dueAmount = clientBalance < 0 ? Math.abs(clientBalance) : 0;
    const isZeroBalance = clientBalance === 0;
    const parsedExtra = Math.max(0, parseFloat(extraAmount) || 0);
    const parsedCustom = Math.max(0, parseFloat(customAmount) || 0);
    const effectiveAmount = dueAmount > 0 ? dueAmount + parsedExtra : parsedCustom;
    const isOverQrLimit = isMobileUser && effectiveAmount > 2000;

    const upiId = activeSettings?.upi_id || '';
    const orgName = activeSettings?.organization_name || activeSettings?.org_name || 'N/A';
    const clientName = client.alias || client.username;

    const amountParam = effectiveAmount > 0 ? `&am=${effectiveAmount.toFixed(2)}` : '';
    const noteText = dueAmount > 0 ? `Settlement UID ${client.id} ${clientName}` : `Recharge UID ${client.id} ${clientName}`;
    const upiUri = upiId
        ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(orgName)}${amountParam}&cu=INR&tn=${encodeURIComponent(noteText)}`
        : '';
    const qrUrl = upiUri
        ? `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(upiUri)}`
        : '';

    const handleCopy = () => {
        if (!upiId) return;
        navigator.clipboard.writeText(upiId).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        }).catch(console.error);
    };

    const handleShareImage = async () => {
        if (!qrUrl) return;
        try {
            setIsSharing(true);
            const response = await fetch(qrUrl);
            const blob = await response.blob();
            const fileName = `UPI-QR-${clientName.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
            const file = new File([blob], fileName, { type: 'image/png' });

            if (navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share({
                    files: [file],
                    title: `UPI Payment QR - ${orgName}`,
                    text: `Payment QR Code for ${orgName} (₹${effectiveAmount.toFixed(2)}) - UPI: ${upiId}`
                });
            } else if (navigator.share) {
                await navigator.share({
                    title: `UPI Payment QR - ${orgName}`,
                    text: `Payment QR Code for ${orgName} (₹${effectiveAmount.toFixed(2)}) - UPI: ${upiId}`,
                    url: qrUrl
                });
            } else {
                // Fallback: direct download of the image
                const blobUrl = URL.createObjectURL(blob);
                const downloadLink = document.createElement('a');
                downloadLink.href = blobUrl;
                downloadLink.download = fileName;
                document.body.appendChild(downloadLink);
                downloadLink.click();
                document.body.removeChild(downloadLink);
                URL.revokeObjectURL(blobUrl);
            }
        } catch (err: any) {
            if (err && err.name === 'AbortError') {
                console.log('User dismissed share dialog');
            } else {
                console.warn('Share failed, initiating direct download fallback:', err);
                try {
                    const downloadLink = document.createElement('a');
                    downloadLink.href = qrUrl;
                    downloadLink.download = `UPI-QR-${clientName.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
                    downloadLink.target = '_blank';
                    document.body.appendChild(downloadLink);
                    downloadLink.click();
                    document.body.removeChild(downloadLink);
                } catch (fallbackErr) {
                    alert('Could not share QR image.');
                }
            }
        } finally {
            setIsSharing(false);
        }
    };

    return createPortal(
        <div className="fixed inset-0 h-[100dvh] bg-black/60 backdrop-blur-sm flex justify-center items-center z-[110] p-2 sm:p-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            <div role="dialog" aria-modal="true" aria-label="Payment Settlement QR" className="flex flex-col max-h-full min-w-0 bg-white rounded-2xl shadow-2xl w-full max-w-md border border-gray-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
                {/* Modal Header */}
                <div className="shrink-0 px-4 py-2 sm:p-4 border-b border-gray-100 bg-slate-900 text-white flex justify-between items-center">
                    <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-xl bg-slate-800 text-slate-300 flex items-center justify-center text-sm border border-slate-700">
                            <i className="fa-solid fa-qrcode"></i>
                        </div>
                        <div>
                            <h3 className="font-bold text-base tracking-tight">Payment Settlement QR</h3>
                        </div>
                    </div>
                    <button type="button" aria-label="Close" onClick={onClose} className="text-gray-400 hover:text-white transition-colors w-11 h-11 shrink-0 rounded-lg">
                        <i className="fa-solid fa-xmark text-lg"></i>
                    </button>
                </div>

                {/* Body Content */}
                <div className="min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-5 text-center space-y-3 [overflow-wrap:anywhere]">
                    {/* Client & Amount summary */}
                    <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 text-left">
                        <div className="flex justify-between items-center mb-1">
                            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Client Name</span>
                            <span className="text-xs font-mono text-slate-500">UID: #{client.id.toString().padStart(4, '0')}</span>
                        </div>
                        <div className="font-bold text-slate-800 text-base mb-3">{clientName}</div>

                        <div className="flex flex-wrap justify-between items-end pt-2 border-t border-slate-200/80">
                            <div>
                                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                                    {dueAmount > 0 ? 'Total Payable (Due + Extra)' : 'Wallet Recharge Amount'}
                                </span>
                                {dueAmount > 0 && (
                                    <span className="text-[11px] text-slate-500 font-semibold">
                                        Due: ₹{dueAmount.toFixed(2)}{parsedExtra > 0 ? ` + Extra: ₹${parsedExtra.toFixed(2)}` : ''}
                                    </span>
                                )}
                                {isZeroBalance && (
                                    <span className="text-xs text-amber-600 font-medium">Balance is ₹0.00</span>
                                )}
                            </div>
                            <span className={`text-2xl font-black ${clientBalance > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                ₹{effectiveAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                            </span>
                        </div>

                        <div className="pt-2 mt-2 border-t border-slate-200/60 space-y-2">
                            {dueAmount > 0 ? (
                                <>
                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <label htmlFor="customUpiExtra" className="text-[10px] font-bold text-slate-500 uppercase tracking-wider whitespace-nowrap">
                                            Add Extra Top-Up (₹):
                                        </label>
                                        <input
                                            id="customUpiExtra"
                                            type="number"
                                            min="0"
                                            step="1"
                                            value={extraAmount}
                                            onChange={(e) => {
                                                const v = e.target.value;
                                                if (v === '' || parseFloat(v) >= 0) setExtraAmount(v);
                                            }}
                                            placeholder="0"
                                            className="w-32 px-2.5 py-1 text-right text-xs font-bold text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                    </div>
                                    <div className="flex items-center justify-between gap-1.5 flex-wrap">
                                        <span className="text-[10px] font-bold text-slate-400 uppercase">Due + Extra:</span>
                                        <div className="flex gap-1.5 flex-wrap">
                                            <button
                                                type="button"
                                                onClick={() => setExtraAmount('0')}
                                                className={`px-2 py-1 text-[11px] font-bold rounded-lg border transition-all ${
                                                    parsedExtra === 0
                                                        ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                                                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                                                }`}
                                            >
                                                Due Only
                                            </button>
                                            {['200', '500', '1000'].map((amt) => (
                                                <button
                                                    key={amt}
                                                    type="button"
                                                    onClick={() => setExtraAmount(amt)}
                                                    className={`px-2 py-1 text-[11px] font-bold rounded-lg border transition-all ${
                                                        extraAmount === amt
                                                            ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                                                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                                                    }`}
                                                >
                                                    +₹{amt}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <label htmlFor="customUpiAmount" className="text-[10px] font-bold text-slate-500 uppercase tracking-wider whitespace-nowrap">
                                            Customise Amount (₹):
                                        </label>
                                        <input
                                            id="customUpiAmount"
                                            type="number"
                                            min="1"
                                            step="1"
                                            value={customAmount}
                                            onChange={(e) => {
                                                const v = e.target.value;
                                                if (v === '' || parseFloat(v) >= 0) setCustomAmount(v);
                                            }}
                                            placeholder="500"
                                            className="w-32 px-2.5 py-1 text-right text-xs font-bold text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                    </div>
                                    <div className="flex items-center justify-between gap-1.5 flex-wrap">
                                        <span className="text-[10px] font-bold text-slate-400 uppercase">Preset:</span>
                                        <div className="flex gap-1.5 flex-wrap">
                                            {['200', '500', '1000'].map((amt) => (
                                                <button
                                                    key={amt}
                                                    type="button"
                                                    onClick={() => setCustomAmount(amt)}
                                                    className={`px-2 py-1 text-[11px] font-bold rounded-lg border transition-all ${
                                                        customAmount === amt
                                                            ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                                                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                                                    }`}
                                                >
                                                    ₹{amt}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>

                    {dueAmount > 0 && (
                        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-left flex items-start gap-2.5">
                            <i className="fa-solid fa-circle-exclamation text-rose-600 mt-0.5 text-sm shrink-0"></i>
                            <div className="text-xs text-rose-900 leading-relaxed">
                                <span className="font-bold block text-rose-700 uppercase text-[10px] tracking-wider mb-0.5">Payment Due Disclaimer</span>
                                <span>Your wallet balance is negative. Please settle your bill via the UPI QR code below.</span>
                            </div>
                        </div>
                    )}

                    {isOverQrLimit && (
                        <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-left flex items-start gap-2.5">
                            <i className="fa-solid fa-triangle-exclamation text-amber-600 mt-0.5 text-sm shrink-0"></i>
                            <div className="text-xs text-amber-900 leading-relaxed font-semibold">
                                Amounts above ₹2,000 cannot be paid via QR code. Please contact admin.
                            </div>
                        </div>
                    )}

                    {/* QR Code Container */}
                    <div className="flex flex-col items-center justify-center p-3 bg-white rounded-2xl border-2 border-dashed border-slate-200 shadow-inner">
                        {isOverQrLimit ? (
                            <div className="w-full max-w-[min(14rem,45dvh)] aspect-square flex flex-col items-center justify-center text-rose-600 text-xs px-4">
                                <i className="fa-solid fa-ban text-4xl mb-2 text-rose-400"></i>
                                <span className="font-bold">QR payment limit is ₹2,000. Please reduce extra amount or contact admin.</span>
                            </div>
                        ) : qrUrl ? (
                            <img
                                src={qrUrl}
                                alt="UPI QR Code"
                                className="w-full max-w-[min(14rem,45dvh)] aspect-square rounded-lg object-contain"
                            />
                        ) : (
                            <div className="w-full max-w-[min(14rem,45dvh)] aspect-square flex flex-col items-center justify-center text-slate-400 text-xs">
                                <i className="fa-solid fa-qrcode text-4xl mb-2 text-slate-300"></i>
                                <span>UPI ID not configured</span>
                            </div>
                        )}
                        {!isOverQrLimit && (
                            <p className="text-[11px] text-slate-400 font-semibold mt-2">Scan with Google Pay, PhonePe, Paytm, or BHIM</p>
                        )}
                    </div>

                    {/* UPI Details & Copy */}
                    <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex items-center justify-between">
                        <div className="text-left">
                            <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">UPI ID / VPA</p>
                            <p className="text-xs font-mono font-bold text-slate-800 select-all">{upiId}</p>
                        </div>
                        <button
                            onClick={handleCopy}
                            className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-xs font-bold text-slate-700 flex items-center gap-1.5 shadow-sm transition-all"
                        >
                            <i className={`fa-solid ${copied ? 'fa-check text-emerald-600' : 'fa-copy text-slate-400'}`}></i>
                            <span>{copied ? 'Copied!' : 'Copy'}</span>
                        </button>
                    </div>
                </div>

                {/* Share QR Code & Close Actions */}
                <div className="flex shrink-0 gap-2 p-3 border-t border-slate-100 [&>button]:min-h-11">
                    <button
                        type="button"
                        onClick={handleShareImage}
                        disabled={!qrUrl || isSharing || isOverQrLimit}
                        className="flex-1 py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white rounded-xl font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                        <i className={`fa-solid ${isSharing ? 'fa-spinner fa-spin' : 'fa-share-nodes'}`}></i>
                        <span>{isSharing ? 'Preparing...' : 'Pay via QR code'}</span>
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        className="py-2.5 px-5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold text-xs transition-all cursor-pointer"
                    >
                        Done
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default PaymentDueModal;
