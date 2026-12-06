import React from 'react';
import { AlertCircle, CheckCircle2, Cloud, Globe, RefreshCw } from 'lucide-react';
import { DEFAULT_WORKER_URL } from '../../../services/shareProposalService';

interface WorkerTestResult {
  tested: boolean;
  success: boolean;
  message: string;
  latencyMs?: number;
}

export const CloudflareWorkerConfigPanel: React.FC<{
  workerUrlInput: string;
  onChangeUrl: (url: string) => void;
  testingWorker: boolean;
  workerTestResult: WorkerTestResult | null;
  onTest: () => void;
  onSave: () => void;
}> = ({ workerUrlInput, onChangeUrl, testingWorker, workerTestResult, onTest, onSave }) => (
  <div className="p-5 rounded-2xl border border-orange-500/30 bg-orange-500/5 dark:bg-orange-950/20 shadow-xs flex flex-col gap-4 animate-in fade-in slide-in-from-top-2 duration-200">
    <div className="flex items-center justify-between [[data-settings-shell=mobile]_&]:flex-col [[data-settings-shell=mobile]_&]:items-start [[data-settings-shell=mobile]_&]:gap-1">
      <div className="flex items-center gap-2">
        <Cloud className="w-4 h-4 text-orange-500" />
        <h4 className="text-sm font-bold text-slate-900 dark:text-white">
          Ajustes de Red &amp; Endpoint de Cloudflare Worker
        </h4>
      </div>
      <span className="text-[10px] font-mono text-zinc-400 break-all">Default: {DEFAULT_WORKER_URL}</span>
    </div>

    <div className="flex flex-col sm:flex-row gap-2.5" data-settings-stack="">
      <div className="relative flex-1">
        <Globe className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={workerUrlInput}
          onChange={(e) => onChangeUrl(e.target.value)}
          placeholder="https://propuesta.electsun.net"
          className="w-full pl-10 pr-3 py-2 rounded-xl text-xs font-mono border border-slate-200 dark:border-zinc-700 bg-white dark:bg-[#121214] text-slate-900 dark:text-zinc-100 outline-none focus:border-orange-500"
        />
      </div>

      <div className="flex items-center gap-2 [[data-settings-shell=mobile]_&>button]:flex-1 [[data-settings-shell=mobile]_&>button]:justify-center">
        <button
          type="button"
          onClick={onTest}
          disabled={testingWorker}
          className="px-3.5 py-2 rounded-xl text-xs font-bold border border-orange-500/40 text-orange-600 dark:text-orange-300 hover:bg-orange-500/10 transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${testingWorker ? 'animate-spin' : ''}`} />
          <span>Probar</span>
        </button>

        <button
          type="button"
          onClick={onSave}
          className="px-4 py-2 rounded-xl text-xs font-bold bg-orange-600 hover:bg-orange-500 text-white transition-all shadow-xs cursor-pointer"
        >
          Guardar
        </button>
      </div>
    </div>

    {workerTestResult && (
      <div
        className={`p-3 rounded-xl text-xs flex items-center justify-between gap-2 border ${
          workerTestResult.success
            ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
            : 'bg-rose-50 dark:bg-rose-950/30 border-rose-500/30 text-rose-700 dark:text-rose-300'
        }`}
      >
        <div className="flex items-center gap-2">
          {workerTestResult.success ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
          )}
          <span>{workerTestResult.message}</span>
        </div>
        {workerTestResult.latencyMs !== undefined && (
          <span className="font-mono text-[10px] opacity-75">Latencia: {workerTestResult.latencyMs}ms</span>
        )}
      </div>
    )}
  </div>
);
