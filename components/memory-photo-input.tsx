'use client';

import { ChangeEvent, useEffect, useState } from 'react';
import { IMAGE_ACCEPT } from '../lib/image-upload';
import { memoryDraftError } from '../lib/memory-draft';

type Props = {
  id: string;
  files: File[];
  onChange: (files: File[]) => void;
  disabled?: boolean;
  label?: string;
};

export default function MemoryPhotoInput({
  id,
  files,
  onChange,
  disabled = false,
  label = 'Зураг',
}: Props) {
  const [previews, setPreviews] = useState<string[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const urls = files.map((file) => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const incoming = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!incoming.length) return;
    const next = [...files, ...incoming];
    const validation = memoryDraftError('Дурсамж', 'family', next);
    if (validation) {
      setError(validation);
      return;
    }
    setError('');
    onChange(next);
  }

  function remove(index: number) {
    onChange(files.filter((_, current) => current !== index));
    setError('');
  }

  return (
    <section className="memory-photo-input memory-composer-wide" aria-labelledby={`${id}-label`}>
      <span id={`${id}-label`} style={{ fontSize: 13, fontWeight: 700, color: 'var(--gt)' }}>{label}</span>
      <label className="heritage-dropzone" htmlFor={id}>
        <input
          id={id}
          type="file"
          accept={IMAGE_ACCEPT}
          multiple
          hidden
          disabled={disabled}
          aria-describedby={`${id}-help`}
          onChange={choose}
        />
        <strong>📷 Зураг сонгох</strong>
        <small id={`${id}-help`}>
          JPG, PNG, WebP, HEIC, GIF, BMP · 20 хүртэл зураг
        </small>
      </label>
      {error && <p role="alert" className="memory-photo-input-error">{error}</p>}
      {files.length > 0 && (
        <div className="heritage-preview-grid" aria-label="Байршуулах зурагнууд">
          {files.map((file, index) => (
            <div className="heritage-preview-item" key={`${file.name}-${file.size}-${file.lastModified}-${index}`}>
              {previews[index] && <img src={previews[index]} alt={`${file.name} зургийн урьдчилан харах`} />}
              <button
                type="button"
                className="heritage-preview-remove"
                disabled={disabled}
                onClick={() => remove(index)}
                aria-label={`${file.name} зургийг жагсаалтаас хасах`}
                title="Хасах"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
