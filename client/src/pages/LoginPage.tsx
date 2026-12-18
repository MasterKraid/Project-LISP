import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import ThemeToggle from '../components/ThemeToggle';
import { apiService } from '../services/api';
import { Lab } from '../types';

const LoginPage: React.FC = () => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  // New User Request state
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [publicLabs, setPublicLabs] = useState<Lab[]>([]);
  const [reqName, setReqName] = useState('');
  const [reqEmail, setReqEmail] = useState('');
  const [reqPassword, setReqPassword] = useState('');
  const [reqLabs, setReqLabs] = useState<number[]>([]);
  const [reqMinVolume, setReqMinVolume] = useState('');
  const [reqSubmitting, setReqSubmitting] = useState(false);
  const [reqSuccess, setReqSuccess] = useState<string | null>(null);
  const [reqError, setReqError] = useState<string | null>(null);

  const { login, user, authError, clearAuthError } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    return () => {
      clearAuthError();
    };
  }, [clearAuthError]);

  useEffect(() => {
    if (isRegisterMode && publicLabs.length === 0) {
      apiService.getPublicLabs().then(setPublicLabs).catch(console.error);
    }
  }, [isRegisterMode, publicLabs.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username || !password) return;
    await login(username, password);
  };

  const toggleLabSelection = (labId: number) => {
    setReqLabs(prev => prev.includes(labId) ? prev.filter(id => id !== labId) : [...prev, labId]);
  };

  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setReqError(null);
    setReqSuccess(null);
    if (!reqName.trim() || !reqEmail.trim() || !reqPassword || reqLabs.length === 0) {
      setReqError('Please fill Name, Gmail ID, Password, and select at least one Lab.');
      return;
    }
    setReqSubmitting(true);
    try {
      const res = await apiService.requestNewUserAccess({
        name: reqName.trim(),
        email: reqEmail.trim(),
        password: reqPassword,
        requested_labs: reqLabs,
        min_monthly_volume: reqMinVolume.trim()
      });
      setReqSuccess(res.message || 'Request submitted successfully! Pending admin approval.');
      setReqName('');
      setReqEmail('');
      setReqPassword('');
      setReqLabs([]);
      setReqMinVolume('');
    } catch (err: any) {
      setReqError(err.message || 'Failed to submit request.');
    } finally {
      setReqSubmitting(false);
    }
  };

  React.useEffect(() => {
    if (user) {
      const targetDashboard = user.role === 'ADMIN'
        ? '/admin-dashboard'
        : (user.role === 'DATA_ENTRY' ? '/data-entry-portal' : '/dashboard');
      navigate(targetDashboard);
    }
  }, [user, navigate]);

  return (
    <div className="flex justify-center items-center min-h-screen bg-gray-100 p-4 relative">
      <ThemeToggle />
      <div className={`w-full ${isRegisterMode ? 'max-w-md' : 'max-w-sm'} p-8 bg-white shadow-xl rounded-xl relative z-10 transition-all`}>
        <div className="flex justify-center mb-6">
          <img src="/company-logo.png" alt="Company Logo" className="h-16" />
        </div>

        {!isRegisterMode ? (
          <form onSubmit={handleSubmit}>
            {authError && (
              <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded-lg relative mb-4 text-sm" role="alert">
                <span className="block sm:inline">{authError}</span>
              </div>
            )}

            <div className="mb-4">
              <label htmlFor="userId" className="sr-only">User ID</label>
              <input
                type="text"
                id="userId"
                name="userId"
                placeholder="User ID"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 transition"
              />
            </div>

            <div className="mb-6">
              <label htmlFor="password" className="sr-only">Password</label>
              <input
                type="password"
                id="password"
                name="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 transition"
              />
            </div>

            <button
              type="submit"
              className="w-full bg-blue-50 text-blue-600 py-3 rounded-lg font-bold text-lg border border-blue-200 hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition-colors flex items-center justify-center gap-2"
            >
              <i className="fa-solid fa-right-to-bracket"></i>
              Login
            </button>

            <div className="mt-5 pt-4 border-t border-gray-100 text-center">
              <button
                type="button"
                onClick={() => {
                  clearAuthError();
                  setReqError(null);
                  setReqSuccess(null);
                  setIsRegisterMode(true);
                }}
                className="text-xs font-bold text-indigo-600 hover:text-indigo-800 uppercase tracking-wider flex items-center justify-center gap-1.5 mx-auto"
              >
                <i className="fa-solid fa-user-plus"></i>
                New User? Request a B2B Code
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleRequestSubmit} className="space-y-3.5">
            <div className="flex items-center justify-between border-b border-gray-100 pb-2">
              <h2 className="text-sm font-black text-gray-800 uppercase tracking-wider">Request B2B Access</h2>
              <button
                type="button"
                onClick={() => setIsRegisterMode(false)}
                className="text-xs font-bold text-gray-500 hover:text-blue-600 flex items-center gap-1"
              >
                <i className="fa-solid fa-arrow-left"></i> Back to Login
              </button>
            </div>

            {reqError && (
              <div className="bg-red-50 border border-red-300 text-red-700 px-3 py-2 rounded-lg text-xs font-semibold">
                {reqError}
              </div>
            )}
            {reqSuccess && (
              <div className="bg-emerald-50 border border-emerald-300 text-emerald-700 px-3 py-2 rounded-lg text-xs font-semibold">
                {reqSuccess}
              </div>
            )}

            <div>
              <label className="text-[10px] font-bold text-gray-500 uppercase block mb-1">Full Name / Center Name</label>
              <input
                type="text"
                value={reqName}
                onChange={e => setReqName(e.target.value)}
                placeholder="e.g. City Diagnostics"
                required
                className="w-full px-3.5 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="text-[10px] font-bold text-gray-500 uppercase block mb-1">Gmail ID</label>
              <input
                type="email"
                value={reqEmail}
                onChange={e => setReqEmail(e.target.value)}
                placeholder="example@gmail.com"
                required
                className="w-full px-3.5 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="text-[10px] font-bold text-gray-500 uppercase block mb-1">Password</label>
              <input
                type="password"
                value={reqPassword}
                onChange={e => setReqPassword(e.target.value)}
                placeholder="Create a password"
                required
                className="w-full px-3.5 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="text-[10px] font-bold text-gray-500 uppercase block mb-1.5">Labs You Want to Work With</label>
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 bg-gray-50 border border-gray-200 rounded-lg">
                {publicLabs.length === 0 ? (
                  <span className="text-xs text-gray-400 italic">Loading laboratories...</span>
                ) : publicLabs.map(lab => {
                  const selected = reqLabs.includes(lab.id);
                  return (
                    <button
                      key={lab.id}
                      type="button"
                      onClick={() => toggleLabSelection(lab.id)}
                      className={`px-2.5 py-1 rounded-md text-xs font-bold border transition-all ${
                        selected
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-100'
                      }`}
                    >
                      {lab.name}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="text-[10px] font-bold text-gray-500 uppercase block mb-1">Minimum Business Volume / Month (₹)</label>
              <input
                type="text"
                value={reqMinVolume}
                onChange={e => setReqMinVolume(e.target.value)}
                placeholder="e.g. ₹25,000"
                required
                className="w-full px-3.5 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <button
              type="submit"
              disabled={reqSubmitting}
              className="w-full bg-indigo-600 text-white py-2.5 rounded-lg font-bold text-sm hover:bg-indigo-700 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <i className={`fa-solid ${reqSubmitting ? 'fa-spinner fa-spin' : 'fa-paper-plane'}`}></i>
              {reqSubmitting ? 'Submitting...' : 'Submit B2B Code Request'}
            </button>
          </form>
        )}
      </div>
      <div className="fixed bottom-4 right-4 text-xs text-slate-500 opacity-90 flex items-center gap-1 font-medium z-0 pointer-events-none select-none">
        <i className="fa-brands fa-creative-commons"></i> Studio Kivx | Created By Tathagata S.
      </div>
    </div>
  );
};

export default LoginPage;
