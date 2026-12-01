"use client";

import { useState, type FormEvent } from "react";
import { smsComposeHref } from "@/lib/sms-link";

const imageTypes = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

export function LandlordForm({ token, address }: { token: string; address: string }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [photo, setPhoto] = useState<{ mimeType: string; data: string } | null>(null);
  const [note, setNote] = useState("");
  const [sms, setSms] = useState("");
  const [pending, setPending] = useState(false);

  async function readPhoto() {
    if (!photo) {
      setNote("Choose a photo first.");
      return;
    }
    setPending(true);
    try {
      const response = await fetch("/api/platform/chase/landlord/read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, image: photo }),
      });
      const payload = (await response.json().catch(() => null)) as { name?: string; phone?: string; email?: string; message?: string } | null;
      if (!response.ok || !payload) {
        setNote(payload?.message || "The photo could not be read.");
        return;
      }
      if (payload.name) setName(payload.name);
      if (payload.phone) setPhone(payload.phone);
      if (payload.email) setEmail(payload.email);
      setNote("Check the name and phone, then save.");
    } finally {
      setPending(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    try {
      const response = await fetch("/api/platform/chase/landlord", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, name, phone, email, photo }),
      });
      const payload = (await response.json().catch(() => null)) as { message?: string; sms?: string } | null;
      setNote(payload?.message || "Nothing was saved.");
      setSms(payload?.sms || "");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={save} className="mt-4 flex flex-col gap-3">
      <p className="text-base text-slate-800">{address || "（没有地址）"}</p>
      <label className="text-sm text-slate-700">
        房东姓名
        <input value={name} onChange={(event) => setName(event.target.value)} required className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
      </label>
      <label className="text-sm text-slate-700">
        电话
        <input value={phone} onChange={(event) => setPhone(event.target.value)} required inputMode="tel" className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
      </label>
      <label className="text-sm text-slate-700">
        邮箱（可不填）
        <input value={email} onChange={(event) => setEmail(event.target.value)} inputMode="email" className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
      </label>
      <label className="text-sm text-slate-700">
        照片或截图
        <input
          type="file"
          accept={imageTypes.join(",")}
          className="mt-1 block w-full text-base"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) {
              setPhoto(null);
              return;
            }
            const reader = new FileReader();
            reader.onload = () => {
              const result = typeof reader.result === "string" ? reader.result : "";
              const data = result.includes(",") ? result.split(",")[1] ?? "" : result;
              setPhoto({ mimeType: file.type, data });
            };
            reader.readAsDataURL(file);
          }}
        />
      </label>
      <button type="button" disabled={pending} onClick={() => void readPhoto()} className="min-h-14 rounded-2xl border border-slate-300 bg-white px-4 text-lg font-semibold text-slate-900">
        读照片
      </button>
      <button type="submit" disabled={pending} className="min-h-14 rounded-2xl bg-brand-navy px-4 text-lg font-semibold text-white">
        保存并开始联系
      </button>
      {note ? <p className="whitespace-pre-wrap text-base text-slate-800">{note}</p> : null}
      {sms ? (
        <>
          <p className="whitespace-pre-wrap rounded-2xl bg-slate-100 px-4 py-3 text-base text-slate-900">{sms}</p>
          <a href={smsComposeHref(phone, sms)} className="flex min-h-14 items-center justify-center rounded-2xl bg-brand-navy px-4 text-lg font-semibold text-white">
            打开短信
          </a>
          <p className="text-sm text-slate-600">从这页不会发出短信。</p>
        </>
      ) : null}
    </form>
  );
}
