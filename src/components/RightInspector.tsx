import { CheckCircle2, ClipboardCheck, Info } from 'lucide-react';
import { DocumentInspectionResult } from '../engine/types';

interface RightInspectorProps {
  document: DocumentInspectionResult | null;
  activePageIndex: number;
}

export function RightInspector({ document, activePageIndex }: RightInspectorProps) {
  const activePage = document?.pages[activePageIndex] ?? null;

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-slate-800 bg-slate-900/90">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-slate-800 px-3.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <ClipboardCheck className="h-3.5 w-3.5 text-sky-400" />
          <span>検版インスペクタ</span>
        </div>
        {document && (
          <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
            読み込み完了
          </span>
        )}
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
        {!document || !activePage ? (
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5 leading-relaxed text-slate-400">
            ファイルを投入すると、印刷方式（グラビア・フレキソ・オフセット）に応じた適性チェック結果と修正ガイドがここに表示されます。
          </div>
        ) : (
          <>
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center gap-2 font-medium text-slate-200">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>ドキュメント構造の読み込み成功</span>
              </div>
              <p className="mt-1.5 leading-relaxed text-slate-400">
                ページ {activePage.pageNumber} の仕上がりサイズ・塗り足しボックスと高精細プレビューをブラウザ内で取得しました。
              </p>
            </div>

            <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center gap-1.5 font-semibold text-slate-300">
                <Info className="h-3.5 w-3.5 text-sky-400" />
                <span>ボックス定義の確認</span>
              </div>
              <ul className="space-y-1.5 text-[11px] text-slate-300">
                <li className="flex items-center justify-between">
                  <span className="text-slate-400">TrimBox（仕上がり枠）</span>
                  <span className={activePage.hasTrimBox ? 'text-emerald-300' : 'text-amber-300'}>
                    {activePage.hasTrimBox ? '定義あり' : '未定義（要確認）'}
                  </span>
                </li>
                <li className="flex items-center justify-between">
                  <span className="text-slate-400">BleedBox（塗り足し枠）</span>
                  <span className={activePage.hasBleedBox ? 'text-emerald-300' : 'text-amber-300'}>
                    {activePage.hasBleedBox ? '定義あり' : '未定義（要確認）'}
                  </span>
                </li>
              </ul>
            </div>

            <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 p-3 text-[11px] leading-relaxed text-slate-500">
              詳細プリフライト検査（フォント・画像解像度・RGB 混在・版数・白版／抜き型・細線・TAC・網点・バーコード）はチケット 02 以降で順次統合されます。
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
