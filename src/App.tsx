import { lazy, Suspense, useEffect, useState } from 'react';
import { CameraScreen } from './screens/CameraScreen';
import { EditScreen } from './screens/EditScreen';
import { GridScreen } from './screens/GridScreen';
import { ToastHost, toast } from './components/Overlay';
import { usePages } from './store/PagesContext';

// pdf-lib is only needed at export time → separate chunk
const ExportModal = lazy(() => import('./screens/ExportModal').then((m) => ({ default: m.ExportModal })));

export type Route =
  | { name: 'camera'; insertAt?: number; returnTo?: 'grid' | 'edit' }
  | { name: 'edit'; pageId?: string; from?: 'camera' | 'grid' }
  | { name: 'grid' };

export default function App() {
  const { loaded, restoredCount } = usePages();
  const [route, setRoute] = useState<Route>({ name: 'camera' });
  const [exportOpen, setExportOpen] = useState(false);

  useEffect(() => {
    if (loaded && restoredCount > 0) toast(`이전 작업 ${restoredCount}페이지를 복구했어요`);
  }, [loaded, restoredCount]);

  return (
    <div className="h-dvh-safe relative w-full overflow-hidden bg-neutral-950 text-white">
      {route.name === 'camera' && <CameraScreen route={route} navigate={setRoute} />}
      {route.name === 'edit' && (
        <EditScreen route={route} navigate={setRoute} onExport={() => setExportOpen(true)} />
      )}
      {route.name === 'grid' && <GridScreen navigate={setRoute} onExport={() => setExportOpen(true)} />}
      {exportOpen && (
        <Suspense fallback={null}>
          <ExportModal onClose={() => setExportOpen(false)} />
        </Suspense>
      )}
      <ToastHost />
    </div>
  );
}
