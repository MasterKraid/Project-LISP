import React, { useEffect, useState } from 'react';
import { apiService } from '../services/api';
import PageHeader from '../components/PageHeader';

interface DailyStat {
  count: number;
  spend: number;
  mrp: number;
}

interface ClientStats {
  total_orders: number;
  total_patients?: number;
  total_spend: number;
  wallet_balance: number;
  current_month_mrp: number;
  current_month_b2b: number;
  current_month_patients: number;
  last_month_b2b: number;
  today?: DailyStat;
  yesterday?: DailyStat;
  day_before?: DailyStat;
}

interface TrendMonth {
  month: string;
  count: number;
  spend: number;
}

interface DailyTrendItem {
  day: number;
  date: string;
  label: string;
  exists?: boolean;
  isToday?: boolean;
  count: number;
  spend: number;
  mrp: number;
}

const ClientAnalysis: React.FC = () => {
  const [stats, setStats] = useState<ClientStats | null>(null);
  const [trend, setTrend] = useState<TrendMonth[]>([]);
  const [dailyTrend, setDailyTrend] = useState<DailyTrendItem[]>([]);
  const [lastMonthDailyTrend, setLastMonthDailyTrend] = useState<DailyTrendItem[]>([]);
  const [currentMonthLabel, setCurrentMonthLabel] = useState<string>('');
  const [lastMonthLabel, setLastMonthLabel] = useState<string>('');
  const [showLastMonthOverlay, setShowLastMonthOverlay] = useState<boolean>(false);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'BI' | 'ADVANCED'>('BI');
  const [timeframe, setTimeframe] = useState<number | 'lifetime'>(3);

  useEffect(() => {
    const fetchAnalysis = async () => {
      try {
        setLoading(true);
        const data = await apiService.getClientAnalysis();
        setStats(data.stats);
        setTrend(data.trend || []);
        setDailyTrend(data.dailyTrend || []);
        setLastMonthDailyTrend(data.lastMonthDailyTrend || []);
        setCurrentMonthLabel(data.currentMonthLabel || 'This Month');
        setLastMonthLabel(data.lastMonthLabel || 'Last Month');
      } catch (err) {
        console.error('Failed to load B2B client analysis', err);
      } finally {
        setLoading(false);
      }
    };
    fetchAnalysis();
  }, []);

  const formatMonthName = (monthStr: string) => {
    if (!monthStr) return '';
    const [year, month] = monthStr.split('-');
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[parseInt(month, 10) - 1]} ${year}`;
  };

  // SVG Chart Dimensions & Computations (limit trend to last 6 months for chart display)
  const chartTrend = trend.slice(-6);
  const chartHeight = 160;
  const chartWidth = 500;
  const maxSpend = chartTrend.length > 0 ? Math.max(...chartTrend.map((t) => t.spend), 1000) : 1000;

  const currentB2B = stats?.current_month_b2b || 0;
  const lastB2B = stats?.last_month_b2b || 0;
  let pctChange = 0;
  let isGrowth = true;
  let hasHistory = lastB2B > 0;
  if (hasHistory) {
    pctChange = ((currentB2B - lastB2B) / lastB2B) * 100;
    isGrowth = pctChange >= 0;
  }

  // Advanced analysis computations
  const last6Months = trend.slice(-6);
  const avgB2BSalesLast6Months = last6Months.length > 0
    ? last6Months.reduce((sum, t) => sum + t.spend, 0) / last6Months.length
    : 0;

  const lifetimeB2B = trend.reduce((sum, t) => sum + t.spend, 0);

  const getGrowthForTimeframe = (monthsCount: number | 'lifetime') => {
    if (trend.length === 0) return { pct: 0, hasData: false, currentVal: 0, priorVal: 0, priorMonthName: '' };
    const currentIdx = trend.length - 1;
    const currentVal = trend[currentIdx]?.spend || 0;

    let priorIdx = 0;
    if (monthsCount !== 'lifetime') {
      priorIdx = currentIdx - monthsCount;
    }

    if (priorIdx < 0 || priorIdx >= trend.length) {
      return { pct: 0, hasData: false, currentVal, priorVal: 0, priorMonthName: '' };
    }

    const priorVal = trend[priorIdx]?.spend || 0;
    const priorMonthName = formatMonthName(trend[priorIdx]?.month);

    if (priorVal === 0) {
      return { pct: currentVal > 0 ? 100 : 0, hasData: true, currentVal, priorVal, priorMonthName };
    }

    const pct = ((currentVal - priorVal) / priorVal) * 100;
    return { pct, hasData: true, currentVal, priorVal, priorMonthName };
  };

  const growthData = getGrowthForTimeframe(timeframe);

  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div className="bg-white p-4 sm:p-6 rounded-2xl shadow-sm border border-slate-200">
        <PageHeader title="Performance Analysis" showActingAs={false} />

        {/* Tab Navigation */}
        <div className="flex gap-4 border-b border-slate-200 pb-px mb-6 print:hidden">
          <button
            onClick={() => setActiveTab('BI')}
            className={`pb-3 px-1 text-xs font-bold uppercase tracking-wider transition-all border-b-2 ${activeTab === 'BI'
              ? 'border-indigo-600 text-indigo-700 font-black'
              : 'border-transparent text-slate-400 hover:text-slate-700'
              }`}
          >
            <i className="fa-solid fa-chart-line mr-2"></i>
            Performance Overview
          </button>
          <button
            onClick={() => setActiveTab('ADVANCED')}
            className={`pb-3 px-1 text-xs font-bold uppercase tracking-wider transition-all border-b-2 ${activeTab === 'ADVANCED'
              ? 'border-indigo-600 text-indigo-700 font-black'
              : 'border-transparent text-slate-400 hover:text-slate-700'
              }`}
          >
            <i className="fa-solid fa-calculator mr-2"></i>
            Advanced Business Analysis
          </button>
        </div>

        {loading ? (
          <div className="flex flex-col items-center justify-center py-24 text-slate-400 gap-3">
            <i className="fa-solid fa-chart-line fa-beat text-3xl text-indigo-650"></i>
            <span className="text-xs font-bold uppercase tracking-widest italic animate-pulse">
              Aggregating business volume metrics...
            </span>
          </div>
        ) : activeTab === 'BI' ? (
          <div className="space-y-6">
            {/* KPI Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              {/* Card 1: Wallet Balance */}
              <div className="bg-gradient-to-br from-indigo-700 to-indigo-900 border border-indigo-950 p-5 rounded-2xl flex flex-col justify-between relative overflow-hidden group shadow-md hover:scale-[1.01] transition-transform duration-200 text-white">
                <div className="absolute right-3 top-3 opacity-15 text-white group-hover:scale-110 transition-transform duration-200">
                  <i className="fa-solid fa-wallet text-3xl"></i>
                </div>
                <span className="text-[10px] font-black text-indigo-250 uppercase tracking-widest leading-none mb-2 block">
                  Wallet Balance
                </span>
                <span className="text-2xl font-black leading-tight">
                  ₹{(stats?.wallet_balance || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
                <div className="text-[9px] font-bold text-indigo-200 leading-none mt-3">
                  Outstanding account funds available
                </div>
              </div>

              {/* Card 2: Total MRP (Current Month) */}
              <div className="bg-sky-50 border border-sky-150 p-5 rounded-2xl flex flex-col justify-between relative overflow-hidden group shadow-sm hover:scale-[1.01] transition-transform duration-200">
                <div className="absolute right-3 top-3 opacity-15 text-sky-600 group-hover:scale-110 transition-transform duration-200">
                  <i className="fa-solid fa-file-invoice-dollar text-3xl"></i>
                </div>
                <span className="text-[10px] font-bold text-sky-600 uppercase tracking-widest leading-none mb-2 block">
                  Total MRP (Current Month)
                </span>
                <span className="text-2xl font-black text-sky-900 leading-tight">
                  ₹{(stats?.current_month_mrp || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
              </div>

              {/* Card 3: Total B2B (Current Month) */}
              <div className="bg-emerald-50 border border-emerald-150 p-5 rounded-2xl flex flex-col justify-between relative overflow-hidden group shadow-sm hover:scale-[1.01] transition-transform duration-200">
                <div className="absolute right-3 top-3 opacity-15 text-emerald-600 group-hover:scale-110 transition-transform duration-200">
                  <i className="fa-solid fa-cart-shopping text-3xl"></i>
                </div>
                <span className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest leading-none mb-2 block">
                  Total B2B (Current Month)
                </span>
                <span className="text-2xl font-black text-emerald-900 leading-tight">
                  ₹{(stats?.current_month_b2b || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
              </div>

              {/* Card 4: This Month's Patients (Swapped ANL-2) */}
              <div className="bg-blue-50 border border-blue-150 p-5 rounded-2xl flex flex-col justify-between relative overflow-hidden group shadow-sm hover:scale-[1.01] transition-transform duration-200">
                <div className="absolute right-3 top-3 opacity-15 text-blue-600 group-hover:scale-110 transition-transform duration-200">
                  <i className="fa-solid fa-users text-3xl"></i>
                </div>
                <span className="text-[10px] font-bold text-blue-600 uppercase tracking-widest leading-none mb-2 block">
                  This Month's Patients
                </span>
                <span className="text-2xl font-black text-blue-900 leading-tight">
                  {stats?.current_month_patients || 0}
                </span>
                <div className="text-[9px] font-bold text-blue-500 leading-none mt-3 flex items-center justify-between">
                  <span>Referred patients this month</span>
                  <span className="bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full font-black text-[8px] uppercase">
                    {stats?.total_orders || 0} Lifetime Patients
                  </span>
                </div>
              </div>

              {/* Card 5: MoM Performance */}
              <div className="bg-amber-50 border border-amber-150 p-5 rounded-2xl flex flex-col justify-between relative overflow-hidden group shadow-sm hover:scale-[1.01] transition-transform duration-200">
                <div className="absolute right-3 top-3 opacity-15 text-amber-600 group-hover:scale-110 transition-transform duration-200">
                  <i className="fa-solid fa-chart-line text-3xl"></i>
                </div>
                <span className="text-[10px] font-bold text-amber-600 uppercase tracking-widest leading-none mb-2 block">
                  Last Month B2B Spend
                </span>
                <span className="text-2xl font-black text-amber-900 leading-tight">
                  ₹{(stats?.last_month_b2b || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
                <div className="text-[9px] font-bold text-amber-500 leading-none mt-3 flex items-center justify-between">
                  <span>Last month volume comparison</span>
                  {hasHistory ? (
                    <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full font-black text-[8px] ${isGrowth ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                      }`}>
                      <i className={isGrowth ? 'fa-solid fa-arrow-trend-up' : 'fa-solid fa-arrow-trend-down'}></i>
                      {pctChange >= 0 ? '+' : ''}{pctChange.toFixed(0)}%
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded-full font-black text-[8px] bg-slate-100 text-slate-500 uppercase">
                      New
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Daily Activity Cards: Today, Yesterday, Day Before */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-white border border-slate-200 p-4 rounded-2xl shadow-sm flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block">Today</span>
                  <div className="text-lg font-black text-slate-800 mt-1">
                    ₹{(stats?.today?.spend || 0).toLocaleString('en-IN', { minimumFractionDigits: 0 })}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {stats?.today?.count || 0} patients , Total MRP: <span className="text-sky-700 font-bold">₹{(stats?.today?.mrp || 0).toLocaleString('en-IN', { minimumFractionDigits: 0 })}</span>
                  </div>
                </div>
                <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center text-sm font-bold">
                  <i className="fa-solid fa-calendar-day"></i>
                </div>
              </div>

              <div className="bg-white border border-slate-200 p-4 rounded-2xl shadow-sm flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block">Yesterday</span>
                  <div className="text-lg font-black text-slate-800 mt-1">
                    ₹{(stats?.yesterday?.spend || 0).toLocaleString('en-IN', { minimumFractionDigits: 0 })}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {stats?.yesterday?.count || 0} patients , Total MRP: <span className="text-sky-700 font-bold">₹{(stats?.yesterday?.mrp || 0).toLocaleString('en-IN', { minimumFractionDigits: 0 })}</span>
                  </div>
                </div>
                <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center text-sm font-bold">
                  <i className="fa-solid fa-clock-rotate-left"></i>
                </div>
              </div>

              <div className="bg-white border border-slate-200 p-4 rounded-2xl shadow-sm flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block">Day Before Yesterday</span>
                  <div className="text-lg font-black text-slate-800 mt-1">
                    ₹{(stats?.day_before?.spend || 0).toLocaleString('en-IN', { minimumFractionDigits: 0 })}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {stats?.day_before?.count || 0} patients , Total MRP: <span className="text-sky-700 font-bold">₹{(stats?.day_before?.mrp || 0).toLocaleString('en-IN', { minimumFractionDigits: 0 })}</span>
                  </div>
                </div>
                <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center text-sm font-bold">
                  <i className="fa-solid fa-backward-step"></i>
                </div>
              </div>
            </div>

            {/* Full-Width Day-to-Day Volume Trend Chart (31-day Calendar Month + Optional Last Month Overlay) */}
            <div className="pt-2">
              <fieldset className="border-2 border-gray-300 p-4 md:p-6 rounded-xl bg-white shadow-sm flex flex-col justify-between min-w-0">
                <legend className="px-3 flex items-center gap-2">
                  <div className="w-7 h-7 rounded bg-emerald-600 flex items-center justify-center text-white shadow-sm">
                    <i className="fa-solid fa-calendar-day text-xs"></i>
                  </div>
                  <span className="text-base font-bold text-gray-800 uppercase tracking-tight">Day-to-Day Volume Trend</span>
                </legend>

                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 mb-3 px-1">
                  <div>
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      {currentMonthLabel || 'This Month'} daily patients &amp; Total B2B overview (Days 1–31)
                    </p>
                    {showLastMonthOverlay && (
                      <div className="flex items-center gap-3 mt-1 text-[10px] font-bold text-slate-500">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600 inline-block"></span>
                          {currentMonthLabel || 'This Month'} (Foreground)
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-sm bg-indigo-300/80 border border-indigo-400 inline-block"></span>
                          {lastMonthLabel || 'Last Month'} (Background)
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[9px] font-black uppercase font-mono">
                    <span className="text-indigo-600 bg-indigo-50 px-2 py-1 rounded border border-indigo-100">
                      {dailyTrend.reduce((s, d) => s + d.count, 0)} Patients
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowLastMonthOverlay(prev => !prev)}
                      className={`px-2.5 py-1 rounded border transition-all flex items-center gap-1.5 cursor-pointer ${
                        showLastMonthOverlay
                          ? 'bg-indigo-600 text-white border-indigo-700 shadow-sm'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                      }`}
                      title="Superimpose last month's daily patient volume behind this month"
                    >
                      <i className="fa-solid fa-layer-group"></i>
                      <span>{showLastMonthOverlay ? 'Hide Last Month' : 'Compare Last Month'}</span>
                    </button>
                  </div>
                </div>

                {dailyTrend.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-20 text-slate-400 italic text-xs font-bold uppercase tracking-wider flex-grow">
                    No daily patient activity recorded for this month.
                  </div>
                ) : (
                  <div className="w-full mt-2 flex-grow flex flex-col justify-end overflow-x-auto pb-2">
                    {(() => {
                      const maxCurCount = Math.max(...dailyTrend.map(d => d.count), 4);
                      const maxPrevCount = showLastMonthOverlay
                        ? Math.max(...lastMonthDailyTrend.map(d => d.count), 0)
                        : 0;
                      const maxDailyCount = Math.max(maxCurCount, maxPrevCount, 4);
                      const dailyWidth = 930;
                      const dailyHeight = 160;
                      const colWidth = (dailyWidth - 40) / Math.max(dailyTrend.length, 1);

                      return (
                        <svg
                          viewBox={`0 0 ${dailyWidth} ${dailyHeight + 44}`}
                          className="w-full min-w-[860px] h-auto overflow-visible select-none"
                        >
                          <defs>
                            <linearGradient id="emeraldDailyGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#059669" />
                              <stop offset="100%" stopColor="#34d399" stopOpacity="0.45" />
                            </linearGradient>
                          </defs>

                          {/* Grid Lines */}
                          {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
                            const y = 10 + dailyHeight * (1 - ratio);
                            return (
                              <g key={idx}>
                                <line
                                  x1="30"
                                  y1={y}
                                  x2={dailyWidth - 10}
                                  y2={y}
                                  stroke="#f1f5f9"
                                  strokeWidth="1"
                                  strokeDasharray="3 3"
                                />
                                <text x="24" y={y + 3} className="text-[9px] font-bold text-slate-400 text-right font-mono" textAnchor="end">
                                  {Math.round(maxDailyCount * ratio)}
                                </text>
                              </g>
                            );
                          })}

                          {/* Bars (Background: Last Month when toggled; Foreground: This Month) */}
                          {dailyTrend.map((d, idx) => {
                            const lm = lastMonthDailyTrend[idx];
                            const x = 34 + idx * colWidth;
                            const bgBarW = Math.max(12, colWidth * 0.76);
                            const fgBarW = showLastMonthOverlay ? Math.max(8, colWidth * 0.48) : Math.max(10, colWidth * 0.65);

                            const barH = d.exists === false ? 0 : (d.count > 0 ? Math.max(6, (d.count / maxDailyCount) * dailyHeight) : 2);
                            const barY = 10 + dailyHeight - barH;

                            const lmCount = lm?.count || 0;
                            const lmBarH = (showLastMonthOverlay && lm && lm.exists !== false)
                              ? (lmCount > 0 ? Math.max(6, (lmCount / maxDailyCount) * dailyHeight) : 2)
                              : 0;
                            const lmBarY = 10 + dailyHeight - lmBarH;

                            const isToday = Boolean(d.isToday);
                            const tooltipWidth = showLastMonthOverlay ? 148 : 114;
                            const tooltipHeight = showLastMonthOverlay ? 46 : 32;
                            const topBarY = showLastMonthOverlay ? Math.min(barY, lmBarY) : barY;
                            const tooltipX = Math.min(Math.max(10, x + colWidth / 2 - tooltipWidth / 2), dailyWidth - tooltipWidth - 8);
                            const tooltipY = Math.max(2, topBarY - tooltipHeight - 6);

                            return (
                              <g key={d.day || idx} className="group cursor-pointer">
                                {/* Invisible hover hit target covering full column height */}
                                <rect
                                  x={x}
                                  y={10}
                                  width={colWidth}
                                  height={dailyHeight}
                                  fill="transparent"
                                />

                                {/* Background Layer: Last Month */}
                                {showLastMonthOverlay && lm && lm.exists !== false && (
                                  <rect
                                    x={x + (colWidth - bgBarW) / 2}
                                    y={lmBarY}
                                    width={bgBarW}
                                    height={lmBarH}
                                    fill={lmCount > 0 ? 'rgba(99, 102, 241, 0.28)' : 'rgba(226, 232, 240, 0.5)'}
                                    stroke={lmCount > 0 ? 'rgba(99, 102, 241, 0.45)' : 'none'}
                                    strokeWidth="1"
                                    rx="3"
                                  />
                                )}

                                {/* Foreground Layer: This Month */}
                                {d.exists !== false && (
                                  <rect
                                    x={x + (colWidth - fgBarW) / 2}
                                    y={barY}
                                    width={fgBarW}
                                    height={barH}
                                    fill={d.count > 0 ? (isToday ? '#0d9488' : 'url(#emeraldDailyGrad)') : '#e2e8f0'}
                                    rx="3"
                                    className="transition-all duration-200 group-hover:brightness-90"
                                  />
                                )}

                                {/* Hover Tooltip (Patients + Total B2B, never Profit) */}
                                <g className="opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                                  <rect
                                    x={tooltipX}
                                    y={tooltipY}
                                    width={tooltipWidth}
                                    height={tooltipHeight}
                                    rx="5"
                                    fill="#0f172a"
                                    className="shadow-lg"
                                  />
                                  <text
                                    x={tooltipX + tooltipWidth / 2}
                                    y={tooltipY + 13}
                                    className="text-[8.5px] font-bold fill-white text-center font-mono"
                                    textAnchor="middle"
                                  >
                                    {d.exists !== false ? `${d.label}: ${d.count} patients` : `Day ${d.day}: N/A`}
                                  </text>
                                  <text
                                    x={tooltipX + tooltipWidth / 2}
                                    y={tooltipY + 25}
                                    className="text-[8.5px] font-bold fill-sky-300 text-center font-mono"
                                    textAnchor="middle"
                                  >
                                    Total B2B: ₹{d.spend.toFixed(0)}
                                  </text>
                                  {showLastMonthOverlay && lm && (
                                    <text
                                      x={tooltipX + tooltipWidth / 2}
                                      y={tooltipY + 38}
                                      className="text-[8px] font-semibold fill-indigo-300 text-center font-mono"
                                      textAnchor="middle"
                                    >
                                      {lm.exists !== false ? `${lm.label}: ${lm.count} pts • ₹${lm.spend.toFixed(0)}` : 'Prev: N/A'}
                                    </text>
                                  )}
                                </g>

                                {/* Day Number & Month Label */}
                                <text
                                  x={x + colWidth / 2}
                                  y={15 + dailyHeight + 11}
                                  className={`text-[9px] font-bold text-center uppercase tracking-tighter ${
                                    isToday ? 'fill-emerald-700 font-black' : d.exists === false ? 'fill-slate-300' : 'fill-slate-500'
                                  }`}
                                  textAnchor="middle"
                                >
                                  {d.day}
                                </text>
                                <text
                                  x={x + colWidth / 2}
                                  y={15 + dailyHeight + 22}
                                  className={`text-[7px] font-semibold text-center uppercase ${
                                    isToday ? 'fill-emerald-600 font-black' : 'fill-slate-400'
                                  }`}
                                  textAnchor="middle"
                                >
                                  {d.label.split(' ')[1]}
                                </text>
                              </g>
                            );
                          })}
                        </svg>
                      );
                    })()}
                  </div>
                )}
              </fieldset>
            </div>
          </div>
        ) : (
          /* ADVANCED BUSINESS ANALYSIS TAB */
          <div className="space-y-8 animate-fade-in">
            {/* Upper KPI summary rows */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Card 1: Last 6 Months Average B2B Sales */}
              <div className="bg-gradient-to-br from-indigo-500 to-blue-600 border border-indigo-200 p-6 rounded-2xl flex flex-col justify-between relative overflow-hidden group shadow-md hover:scale-[1.01] transition-transform duration-200 text-white">
                <div className="absolute right-4 top-4 opacity-10 text-white group-hover:scale-110 transition-transform duration-200">
                  <i className="fa-solid fa-calculator text-5xl"></i>
                </div>
                <div>
                  <span className="text-[10px] font-black text-indigo-100 uppercase tracking-widest leading-none mb-2 block">
                    Last 6 Months Average B2B Sales
                  </span>
                  <span className="text-3xl font-black leading-tight block mt-1">
                    ₹{(avgB2BSalesLast6Months).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="text-[10px] font-bold text-indigo-150 leading-normal mt-4">
                  Calculated based on total ledger deductions from the past 6 billing cycles.
                </div>
              </div>

              {/* Card 2: Lifetime B2B Sales */}
              <div className="bg-gradient-to-br from-slate-800 to-slate-950 border border-slate-900 p-6 rounded-2xl flex flex-col justify-between relative overflow-hidden group shadow-md hover:scale-[1.01] transition-transform duration-200 text-white">
                <div className="absolute right-4 top-4 opacity-10 text-white group-hover:scale-110 transition-transform duration-200">
                  <i className="fa-solid fa-gem text-5xl"></i>
                </div>
                <div>
                  <span className="text-[10px] font-black text-amber-300 uppercase tracking-widest leading-none mb-2 block">
                    Lifetime Cumulative B2B Sales
                  </span>
                  <span className="text-3xl font-black leading-tight block mt-1 text-amber-100">
                    ₹{lifetimeB2B.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="text-[10px] font-bold text-slate-400 leading-normal mt-4">
                  Total gross business volume processed through your B2B account to date.
                </div>
              </div>
            </div>

            {/* Spends & Volume Trend (Moved from Performance Overview to Advanced Tab) */}
            <fieldset className="border-2 border-gray-300 p-4 md:p-6 rounded-2xl bg-white shadow-sm flex flex-col justify-between min-w-0">
              <legend className="px-3 flex items-center gap-2">
                <div className="w-7 h-7 rounded bg-indigo-600 flex items-center justify-center text-white shadow-sm">
                  <i className="fa-solid fa-chart-column text-xs"></i>
                </div>
                <span className="text-base font-bold text-gray-800 uppercase tracking-tight">Spends &amp; Volume Trend</span>
              </legend>

              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-2 px-1">
                Monthly Total B2B spend and patient volume trend
              </p>

              {chartTrend.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-slate-400 italic text-xs font-bold uppercase tracking-wider">
                  No volume trend details available.
                </div>
              ) : (
                <div className="w-full mt-6 overflow-x-auto">
                  <svg
                    viewBox={`0 0 ${chartWidth} ${chartHeight + 40}`}
                    className="w-full min-w-[400px] h-auto overflow-visible select-none"
                  >
                    {/* Grid Lines */}
                    {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
                      const y = 10 + chartHeight * (1 - ratio);
                      return (
                        <g key={idx}>
                          <line
                            x1="40"
                            y1={y}
                            x2={chartWidth - 10}
                            y2={y}
                            stroke="#e2e8f0"
                            strokeWidth="1"
                            strokeDasharray="4 4"
                          />
                          <text x="32" y={y + 3} className="text-[9px] font-bold text-slate-400 text-right font-mono" textAnchor="end">
                            ₹{Math.round(maxSpend * ratio)}
                          </text>
                        </g>
                      );
                    })}

                    {/* Render Bars */}
                    {chartTrend.map((t, idx) => {
                      const colWidth = (chartWidth - 50) / chartTrend.length;
                      const x = 50 + idx * colWidth;
                      const barWidth = colWidth * 0.45;
                      const barHeight = (t.spend / maxSpend) * chartHeight;
                      const barY = 10 + chartHeight - barHeight;

                      return (
                        <g key={idx} className="group cursor-pointer">
                          <rect
                            x={x}
                            y={barY}
                            width={barWidth}
                            height={barHeight}
                            fill="url(#indigoGrad)"
                            rx="4"
                            className="transition-all duration-200 hover:brightness-95 hover:shadow"
                          />
                          <text
                            x={x + barWidth / 2}
                            y={barY - 5}
                            className="text-[9px] font-black text-indigo-700 opacity-0 group-hover:opacity-100 transition-opacity text-center font-mono"
                            textAnchor="middle"
                          >
                            Total B2B: ₹{t.spend} ({t.count} patients)
                          </text>
                          {/* X-axis labels */}
                          <text
                            x={x + barWidth / 2}
                            y={15 + chartHeight + 10}
                            className="text-[10px] font-bold text-slate-500 text-center uppercase tracking-wide"
                            textAnchor="middle"
                          >
                            {formatMonthName(t.month)}
                          </text>
                          <text
                            x={x + barWidth / 2}
                            y={15 + chartHeight + 24}
                            className="text-[9px] font-black bg-indigo-100 text-indigo-700 px-1 rounded-full text-center font-mono"
                            textAnchor="middle"
                          >
                            {t.count} Patients
                          </text>
                        </g>
                      );
                    })}

                    {/* Gradients */}
                    <defs>
                      <linearGradient id="indigoGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#4f46e5" />
                        <stop offset="100%" stopColor="#818cf8" stopOpacity="0.4" />
                      </linearGradient>
                    </defs>
                  </svg>
                </div>
              )}
            </fieldset>

            {/* Timeframe selector and growth analysis widget */}
            <fieldset className="border-2 border-indigo-100 p-5 rounded-2xl bg-indigo-50/20 shadow-sm relative min-w-0">
              <legend className="px-3 flex items-center gap-2">
                <div className="w-6 h-6 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-sm">
                  <i className="fa-solid fa-chart-line text-[10px]"></i>
                </div>
                <span className="text-sm font-bold text-indigo-900 uppercase tracking-wide">Growth Comparator Widget</span>
              </legend>

              <div className="flex flex-col lg:flex-row gap-6 items-center">
                {/* Timeframe buttons */}
                <div className="flex-1 w-full space-y-3">
                  <h4 className="m-0 text-xs font-bold text-slate-500 uppercase tracking-wider ml-1">Select Analysis Window</h4>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      { label: '3 Months', value: 3 },
                      { label: '6 Months', value: 6 },
                      { label: '9 Months', value: 9 },
                      { label: 'Lifetime', value: 'lifetime' }
                    ].map((btn) => (
                      <button
                        key={btn.label}
                        onClick={() => setTimeframe(btn.value as any)}
                        className={`py-3 px-2 rounded-xl text-xs font-black uppercase transition-all shadow-sm ${timeframe === btn.value
                          ? 'bg-indigo-600 text-white scale-[1.02]'
                          : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-55'
                          }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[10px] text-slate-400 font-medium ml-1">
                    Compares current month B2B sales against the sales recorded at the baseline period of the selected window.
                  </p>
                </div>

                {/* Growth result card */}
                <div className="w-full lg:w-96 bg-white border border-indigo-100 p-5 rounded-2xl shadow-sm flex flex-col justify-between gap-4">
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                      Growth Rate ({timeframe === 'lifetime' ? 'Lifetime' : `${timeframe} Months`})
                    </span>
                    {growthData.hasData ? (
                      <div className="flex items-center gap-3 mt-2">
                        <span className={`text-4xl font-black tracking-tight ${growthData.pct >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {growthData.pct >= 0 ? '+' : ''}{growthData.pct.toFixed(0)}%
                        </span>
                        <div className={`w-8 h-8 rounded-full flex items-center justify-center ${growthData.pct >= 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>
                          <i className={`fa-solid text-sm ${growthData.pct >= 0 ? 'fa-arrow-up-long' : 'fa-arrow-down-long'}`}></i>
                        </div>
                      </div>
                    ) : (
                      <div className="text-sm font-bold text-slate-400 mt-2 italic">
                        Insufficient history in window
                      </div>
                    )}
                  </div>

                  <div className="border-t border-slate-100 pt-3 space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="font-semibold text-slate-500">Current Month B2B:</span>
                      <span className="font-bold text-slate-800 font-mono">₹{currentB2B.toLocaleString('en-IN', { minimumFractionDigits: 0 })}</span>
                    </div>
                    <div className="flex justify-between text-[11px]">
                      <span className="font-semibold text-slate-500">
                        {timeframe === 'lifetime' ? 'Baseline Month:' : `Baseline (${growthData.priorMonthName || 'N/A'}):`}
                      </span>
                      <span className="font-bold text-slate-800 font-mono">₹{growthData.priorVal.toLocaleString('en-IN', { minimumFractionDigits: 0 })}</span>
                    </div>
                  </div>
                </div>
              </div>
            </fieldset>

            {/* Time frame (Which Month) and B2B sales historical list */}
            <fieldset className="border-2 border-slate-300 p-4 md:p-6 rounded-2xl bg-white shadow-sm min-w-0">
              <legend className="px-3 flex items-center gap-2">
                <div className="w-6 h-6 rounded bg-slate-700 flex items-center justify-center text-white shadow-sm">
                  <i className="fa-solid fa-list-ol text-[10px]"></i>
                </div>
                <span className="text-sm font-bold text-slate-800 uppercase tracking-wide">Historical Monthly Sales Matrix</span>
              </legend>

              <div className="w-full overflow-x-auto">
                <table className="w-full min-w-[600px] text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200">
                      <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Billing Month</th>
                      <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">Patient Count</th>
                      <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-widest text-right">B2B Volume</th>
                      <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">MoM Growth</th>
                      <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Share Weight</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {trend.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-400 italic text-xs font-bold uppercase tracking-wider">
                          No historical logs recorded.
                        </td>
                      </tr>
                    ) : (
                      [...trend].reverse().map((t, idx, arr) => {
                        // Chronological order was ascending, so in reversed array:
                        // t corresponds to arr[idx].
                        // The preceding month chronologically is the one after it in the reversed array (index idx + 1).
                        const nextMonthInList = arr[idx + 1];
                        const prevMonthSpend = nextMonthInList ? nextMonthInList.spend : 0;

                        let momPct = 0;
                        let hasPrev = prevMonthSpend > 0;
                        if (hasPrev) {
                          momPct = ((t.spend - prevMonthSpend) / prevMonthSpend) * 100;
                        }

                        // Share of maximum monthly spend for progress weight bar
                        const maxSpendOverall = Math.max(...trend.map(item => item.spend), 1);
                        const weightPct = `${(t.spend / maxSpendOverall) * 100}%`;

                        return (
                          <tr key={t.month} className="hover:bg-slate-50/50 transition-colors">
                            <td className="py-3.5 px-4 font-bold text-slate-700 text-xs">
                              {formatMonthName(t.month)}
                            </td>
                            <td className="py-3.5 px-4 text-center">
                              <span className="px-2.5 py-0.5 bg-slate-100 text-slate-600 rounded-full font-black text-[10px] font-mono">
                                {t.count} Patients
                              </span>
                            </td>
                            <td className="py-3.5 px-4 text-right font-bold text-slate-800 font-mono text-xs">
                              ₹{t.spend.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                            </td>
                            <td className="py-3.5 px-4 text-center">
                              {hasPrev ? (
                                <span className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full font-black text-[9px] font-mono ${momPct >= 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                                  }`}>
                                  <i className={`fa-solid text-[8px] ${momPct >= 0 ? 'fa-arrow-up' : 'fa-arrow-down'}`}></i>
                                  {momPct.toFixed(0)}%
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full font-black text-[9px] bg-slate-100 text-slate-500 uppercase">
                                  Initial
                                </span>
                              )}
                            </td>
                            <td className="py-3.5 px-4 min-w-[120px]">
                              <div className="flex items-center gap-3">
                                <div className="w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
                                  <div
                                    style={{ width: weightPct }}
                                    className="bg-indigo-500 h-full rounded-full transition-all duration-300"
                                  ></div>
                                </div>
                                <span className="text-[9px] font-bold text-slate-400 font-mono text-right w-8">
                                  {((t.spend / maxSpendOverall) * 100).toFixed(0)}%
                                </span>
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
          </div>
        )}
      </div>
    </div>
  );
};

export default ClientAnalysis;
