"use client";

import { useState, useRef, useCallback } from "react";
import { audioFileName, pickAudioMimeType } from "@/lib/audio-recording";

interface Props {
  value: string;
  onChange: (text: string) => void;
  /** マイクのボタンだけを出す（チャットの入力欄の横など） */
  compact?: boolean;
}

const MAX_RECORDING_SECONDS = 20;

export default function VoiceRecorder({ value, onChange, compact = false }: Props) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  const stopRecordingRef = useRef<() => void>();

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });

      // iPhone は webm で録音できないので、端末が対応している形式を選ぶ
      const picked = pickAudioMimeType();
      const mediaRecorder = new MediaRecorder(stream, picked ? { mimeType: picked, audioBitsPerSecond: 16000 } : undefined);
      const mimeType = mediaRecorder.mimeType || picked || "audio/webm";

      chunksRef.current = [];
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      const startedAt = Date.now();
      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: mimeType });
        // すぐ止めると音声がほぼ空になり、OpenAI が「短すぎる」と 400 を返すので、送る前に止める
        if (Date.now() - startedAt < 1000 || blob.size < 1000) {
          alert("録音が短すぎました。マイクを押してから1秒以上話してください。");
          return;
        }
        await transcribeAudio(blob);
      };

      // 区切り（timeslice）を付けると iPhone では壊れた音声になり OpenAI が 400 を返すため、止めたときに1つにまとめて受け取る
      mediaRecorder.start();
      setIsRecording(true);
      setRecordingTime(0);

      let seconds = 0;
      timerRef.current = setInterval(() => {
        seconds += 1;
        setRecordingTime(seconds);
        if (seconds >= MAX_RECORDING_SECONDS) {
          stopRecordingRef.current?.();
        }
      }, 1000);
    } catch {
      alert("マイクへのアクセスが許可されていません");
    }
  }, []);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current?.state === "recording") {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  stopRecordingRef.current = stopRecording;

  const transcribeAudio = async (blob: Blob) => {
    setIsTranscribing(true);
    try {
      if (blob.size > 2 * 1024 * 1024) {
        throw new Error("音声ファイルが大きすぎます。短めに録音してください。");
      }

      const formData = new FormData();
      formData.append("audio", blob, audioFileName(blob.type));

      const res = await fetch("/api/transcribe", {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        let errorMsg = "文字起こしに失敗しました";
        try {
          const err = await res.json();
          errorMsg = err.error || errorMsg;
        } catch {
          // Response may not be JSON
        }
        throw new Error(errorMsg);
      }

      const { text } = await res.json();
      onChange(value ? `${value}\n${text}` : text);
    } catch (err) {
      alert(err instanceof Error ? err.message : "文字起こしに失敗しました");
    } finally {
      setIsTranscribing(false);
    }
  };

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  const remaining = MAX_RECORDING_SECONDS - recordingTime;

  if (compact) {
    return (
      <button
        type="button"
        onClick={isRecording ? stopRecording : startRecording}
        disabled={isTranscribing}
        aria-label={isRecording ? `録音を止める（残り${remaining}秒）` : isTranscribing ? '文字起こし中' : '音声で入力'}
        title={isRecording ? '録音を止める' : '音声で入力'}
        className={`relative flex-shrink-0 w-11 h-11 rounded-full flex items-center justify-center transition-colors ${
          isRecording
            ? 'bg-red-600 text-white animate-pulse'
            : isTranscribing
              ? 'bg-gray-200 text-gray-400'
              : 'bg-red-50 text-red-600 border border-red-200 hover:bg-red-100'
        }`}
      >
        {isTranscribing ? (
          <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
        ) : isRecording ? (
          <span className="text-[11px] font-bold tabular-nums">{remaining}</span>
        ) : (
          <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
            <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
            <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
          </svg>
        )}
      </button>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        {!isRecording ? (
          <button
            onClick={startRecording}
            disabled={isTranscribing}
            className={`flex items-center justify-center gap-3 w-full px-6 py-4 rounded-xl text-base font-bold transition-colors ${
              isTranscribing
                ? "bg-gray-200 text-gray-400 cursor-not-allowed"
                : "bg-red-50 text-red-600 hover:bg-red-100 border-2 border-red-300 active:scale-[0.98]"
            }`}
          >
            <svg className="w-7 h-7" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
              <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
            </svg>
            音声入力
          </button>
        ) : (
          <button
            onClick={stopRecording}
            className="flex items-center justify-center gap-3 w-full px-6 py-4 rounded-xl text-base font-bold bg-red-600 text-white hover:bg-red-700 animate-pulse active:scale-[0.98]"
          >
            <span className="w-4 h-4 bg-white rounded-sm" />
            録音停止 {formatTime(recordingTime)}
            <span className="text-sm font-normal opacity-80">残り {remaining}秒</span>
          </button>
        )}
      </div>

      {isTranscribing && (
        <div className="flex items-center justify-center gap-2 py-3 text-gray-500">
          <svg
            className="animate-spin h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
            />
          </svg>
          <span className="text-sm font-medium">文字起こし中...</span>
        </div>
      )}

      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="所見を入力してください。&#10;例：外壁コーキング部に経年劣化によるひび割れを確認。幅0.5mm程度。雨水浸入のリスクあり。"
        rows={4}
        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-murata-primary focus:border-transparent resize-y"
      />
      <p className="text-xs text-gray-400">
        音声入力した内容はテキストに変換されます。手動で編集も可能です。（最大{MAX_RECORDING_SECONDS}秒）
      </p>
    </div>
  );
}
