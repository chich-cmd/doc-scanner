import { useEffect, useState, type ImgHTMLAttributes } from 'react';
import { getBlob, type BlobKind } from '../lib/db';

/** Renders an image straight from IndexedDB. The object URL exists only while
 *  mounted and is revoked on unmount / when the source changes. */
export function useBlobUrl(id: string | undefined, kind: BlobKind, rev = 0) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    let created: string | null = null;
    getBlob(id, kind).then((b) => {
      if (!alive || !b) return;
      created = URL.createObjectURL(b);
      setUrl(created);
    });
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
      setUrl(null);
    };
  }, [id, kind, rev]);
  return url;
}

export function BlobImage({
  id,
  kind,
  version,
  ...rest
}: { id: string; kind: BlobKind; version?: number } & ImgHTMLAttributes<HTMLImageElement>) {
  const url = useBlobUrl(id, kind, version);
  if (!url) return <div className={rest.className} />;
  return <img src={url} draggable={false} {...rest} />;
}
