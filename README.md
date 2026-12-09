# 포켓 스캐너 — 100% 클라이언트 사이드 문서 스캐너 PWA

로그인·서버 없이 브라우저 안에서 촬영 → 자동 테두리 인식/원근 보정 → 스캔 필터 → PDF 병합·압축까지 처리합니다.

## 실행
```bash
npm install        # postinstall이 OpenCV.js를 public/opencv/ 로 복사 (self-host, 오프라인 가능)
npm run dev        # http://<PC-IP>:5173 — 모바일 카메라는 HTTPS(또는 localhost)에서만 동작
npm run build && npm run preview
```
> 휴대폰 실기기 테스트는 HTTPS가 필요합니다. (예: `npx vite --host` + 터널링 도구, 또는 HTTPS 정적 호스팅에 `dist/` 배포)

## 구조
```
src/
├─ lib/  opencv.ts(비동기 로더+MatGuard) · db.ts(idb, Blob 저장) · image.ts · ingest.ts · processor.ts(백그라운드 처리 큐) · pdf.ts(pdf-lib)
├─ cv/   edgeDetection · perspectiveWarp · filters · colorDropout · pipeline(순수 OpenCV) · render(캔버스 래퍼)
├─ store/PagesContext.tsx   페이지 메타데이터만 React state에 보관
└─ screens/ CameraScreen · EditScreen(+edit/CropEditor, edit/EraserLayer) · GridScreen · ExportModal
```

## 설계 포인트
- **메모리**: 모든 `cv.Mat`/`MatVector`는 `MatGuard`로 추적 후 `finally`에서 `delete()`. 사용한 캔버스는 0×0으로 축소해 iOS 캔버스 메모리 한도 회피.
- **iOS 안정성**: 원본/보정본/썸네일은 IndexedDB에 `Blob`으로만 저장. `<BlobImage>`가 마운트 시 `createObjectURL`, 언마운트 시 `revokeObjectURL`. 원본은 긴 변 3200px로 제한.
- **편집 데이터는 비파괴**: 페이지마다 `{corners, rotation, brightness, contrast, filter, colorDropout, strokes}`만 저장하고, 원본에서 언제든 재렌더링. 편집 화면은 1400px 미리보기, 저장 시 백그라운드 큐가 최대 3000px 풀해상도로 처리.
- **파이프라인**: 원근 보정 → 컬러 필기 제거 → 필터 → 밝기/대비 → 회전 → 화이트아웃 스트로크(렌더 시점에 주변 종이색 자동 샘플링, 정규화 좌표라 회전에도 유지).
- **컬러 필기 제거**: 펜(채도↑·어두움)은 종이색으로 치환, 형광펜(채도↑·밝음) 영역은 휘도 보존 채움 → 형광펜 아래 검정 글자 유지.
- **PDF**: A4(가로/세로 자동), 고화질은 저장된 92% JPEG를 재압축 없이 그대로 삽입. 예상 용량은 샘플 페이지(최대 3장)를 실제 인코딩해 추정.
- **공유**: iOS는 긴 PDF 생성 중 사용자 제스처가 만료될 수 있어, 그 경우 생성된 PDF를 캐시하고 "한 번 더 눌러주세요" 안내.
