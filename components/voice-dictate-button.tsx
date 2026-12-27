'use client';

import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0?: { transcript?: string };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

interface VoiceDictateButtonProps {
  onTranscript: (text: string) => void;
  disabled?: boolean;
  lang?: string;
  label?: string;
}

export function VoiceDictateButton({
  onTranscript,
  disabled = false,
  lang = 'mn-MN',
  label = 'Дуугаар бичих',
}: VoiceDictateButtonProps) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [hint, setHint] = useState('');
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    setSupported(Boolean(getSpeechRecognitionCtor()));
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore stop errors on unmount
      }
      recognitionRef.current = null;
    };
  }, []);

  if (!supported) return null;

  function toggleListening() {
    if (disabled) return;
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    setHint('');
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = false;

    rec.onresult = (event) => {
      const parts: string[] = [];
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        if (res?.isFinal && res[0]?.transcript) {
          parts.push(res[0].transcript.trim());
        }
      }
      const chunk = parts.join(' ').trim();
      if (chunk) {
        onTranscriptRef.current(chunk);
      }
    };

    rec.onerror = (event) => {
      if (event?.error === 'not-allowed') {
        setHint('Микрофоны зөвшөөрөл олгоно уу.');
      } else if (event?.error && event.error !== 'no-speech' && event.error !== 'aborted') {
        setHint('Дуу танихад алдаа гарлаа.');
      }
      setListening(false);
    };

    rec.onend = () => {
      setListening(false);
    };

    try {
      recognitionRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
      setHint('Микрофон эхлүүлж чадсангүй.');
    }
  }

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <button
        type="button"
        onClick={toggleListening}
        disabled={disabled}
        aria-pressed={listening}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          minHeight: 34,
          padding: '5px 11px',
          borderRadius: 999,
          fontSize: 12.5,
          fontWeight: 700,
          cursor: disabled ? 'not-allowed' : 'pointer',
          border: listening ? '1.5px solid var(--red)' : '1px solid var(--goldl)',
          background: listening ? 'var(--red)' : 'var(--card, var(--bg))',
          color: listening ? 'var(--pt)' : 'var(--hd)',
        }}
      >
        {listening ? <MicOff size={14} aria-hidden="true" /> : <Mic size={14} aria-hidden="true" />}
        {listening ? 'Зогсоох (сонсож байна…)' : label}
      </button>
      {hint && (
        <span role="status" style={{ fontSize: 12, color: 'var(--red)' }}>
          {hint}
        </span>
      )}
    </span>
  );
}
