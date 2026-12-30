import { useEffect, useRef, useState } from "react";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  Chip,
  Divider,
  Input,
  Progress,
  Select,
  SelectItem,
  Switch,
} from "@heroui/react";

type Alarm = {
  id: string;
  time: string;
  label: string;
  enabled: boolean;
  days: number[];
  targetAt?: string;
  createdAt?: string;
  snoozeAt?: string;
  lastTriggered?: string;
};
type DueAlarm = { alarm: Alarm; missed: boolean };

export function findDueAlarm(alarms: Alarm[], now: Date): DueAlarm | undefined {
  const nowMs = now.getTime();
  const today = dateKey(now);
  for (const alarm of alarms) {
    if (!alarm.enabled) continue;
    if (alarm.snoozeAt) {
      if (new Date(alarm.snoozeAt).getTime() <= nowMs) return { alarm, missed: false };
      continue;
    }
    if (alarm.targetAt) {
      const targetMs = new Date(alarm.targetAt).getTime();
      if (targetMs <= nowMs && alarm.lastTriggered !== today) return { alarm, missed: nowMs - targetMs > 1_500 };
      continue;
    }
    if (alarm.lastTriggered === today || (alarm.days.length && !alarm.days.includes(now.getDay()))) continue;
    const [hour, minute] = alarm.time.split(":").map(Number);
    const target = new Date(now);
    target.setHours(hour, minute, 0, 0);
    if (target.getTime() <= nowMs && (!alarm.createdAt || new Date(alarm.createdAt).getTime() <= target.getTime())) {
      return { alarm, missed: nowMs - target.getTime() > 1_500 };
    }
  }
  return undefined;
}

export function snoozeUntil(nowMs: number): string {
  return new Date(nowMs + 5 * 60_000).toISOString();
}

const beepWav = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

const storageKey = "nicetools.alarms";
const weekdays = ["日", "一", "二", "三", "四", "五", "六"];

const hours = Array.from({ length: 24 }, (_, value) => String(value).padStart(2, "0"));
const minutes = Array.from({ length: 60 }, (_, value) => String(value).padStart(2, "0"));

function loadAlarms(): Alarm[] {
  try {
    const value = localStorage.getItem(storageKey);
    return value ? (JSON.parse(value) as Alarm[]) : [];
  } catch {
    return [];
  }
}

function formatTime(date: Date) {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function dateKey(date: Date) {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function nextAlarmTime(alarm: Alarm, now: Date): Date | undefined {
  if (!alarm.enabled) return undefined;
  if (alarm.snoozeAt) return new Date(alarm.snoozeAt);
  if (alarm.targetAt) return new Date(alarm.targetAt);
  const [hours, minutes] = alarm.time.split(":").map(Number);
  for (let offset = 0; offset < 7; offset += 1) {
    const candidate = new Date(now);
    candidate.setHours(hours, minutes, 0, 0);
    candidate.setDate(candidate.getDate() + offset);
    if (candidate <= now) continue;
    if (alarm.days.length === 0 || alarm.days.includes(candidate.getDay())) return candidate;
  }
  return undefined;
}

export default function AlarmClock() {
  const [alarms, setAlarms] = useState<Alarm[]>(loadAlarms);
  const [now, setNow] = useState(() => new Date());
  const [time, setTime] = useState("07:00");
  const [label, setLabel] = useState("");
  const [days, setDays] = useState<number[]>([]);
  const [ringing, setRinging] = useState<Alarm>();
  const [missedRing, setMissedRing] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const [audioStatus, setAudioStatus] = useState("请先授权声音，闹钟才能播放提示音。");
  const audioContext = useRef<AudioContext>();
  const beepTimer = useRef<number>();
  const worker = useRef<Worker>();
  const wakeLock = useRef<WakeLockSentinel>();
  const fallbackAudio = useRef<HTMLAudioElement>(null);
  const alarmsRef = useRef(alarms);
  const ringingRef = useRef(ringing);
  const lastChecked = useRef(0);
  useEffect(() => {
    alarmsRef.current = alarms;
    localStorage.setItem(storageKey, JSON.stringify(alarms));
  }, [alarms]);

  useEffect(() => {
    ringingRef.current = ringing;
  }, [ringing]);
  useEffect(() => {
    const title = document.title;
    const timer = window.setInterval(() => {
      document.title = ringingRef.current ? (document.title === "响铃中！ · NiceTools" ? title : "响铃中！ · NiceTools") : title;
    }, 900);
    return () => { window.clearInterval(timer); document.title = title; };
  }, []);

  async function acquireWakeLock() {
    if (!("wakeLock" in navigator) || wakeLock.current) return;
    try {
      wakeLock.current = await navigator.wakeLock.request("screen");
      setWakeLockActive(true);
      wakeLock.current.addEventListener("release", () => { wakeLock.current = undefined; setWakeLockActive(false); });
    } catch { setWakeLockActive(false); }
  }

  function releaseWakeLock() {
    void wakeLock.current?.release();
    wakeLock.current = undefined;
    setWakeLockActive(false);
  }

  useEffect(() => {
    if (alarms.some((alarm) => alarm.enabled) && !ringing) void acquireWakeLock();
    else releaseWakeLock();
    const restore = () => { if (!ringingRef.current && alarmsRef.current.some((alarm) => alarm.enabled)) void acquireWakeLock(); };
    document.addEventListener("visibilitychange", restore);
    window.addEventListener("focus", restore);
    return () => { document.removeEventListener("visibilitychange", restore); window.removeEventListener("focus", restore); };
  }, [alarms, ringing]);

  function beep() {
    const context = audioContext.current;
    if (!context || context.state !== "running") return false;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.3);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.32);
    return true;
  }

  async function playFallback() {
    const audio = fallbackAudio.current;
    if (!audio) return false;
    try { audio.currentTime = 0; await audio.play(); return true; } catch { return false; }
  }

  function pulse() {
    const played = beep();
    void playFallback();
    if ("vibrate" in navigator) navigator.vibrate([300, 150, 300]);
    return played;
  }

  function startRinging(alarm: Alarm, missed: boolean) {
    if (ringingRef.current) return;
    setMissedRing(missed);
    setRinging(alarm);
    releaseWakeLock();
    if (!pulse()) setAudioStatus("声音未授权；请授权声音并保持该页签在前台，闹钟也会尝试备用音频。");
    beepTimer.current = window.setInterval(pulse, 850);
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(alarm.label || "闹钟提醒", { body: missed ? "闹钟已错过，现在补响" : `${alarm.time} 时间到了` });
    }
  }

  function stopSound() {
    if (beepTimer.current) window.clearInterval(beepTimer.current);
    beepTimer.current = undefined;
    if (fallbackAudio.current) { fallbackAudio.current.pause(); fallbackAudio.current.currentTime = 0; }
    if ("vibrate" in navigator) navigator.vibrate(0);
  }

  function dismiss() {
    const active = ringingRef.current;
    stopSound();
    setRinging(undefined);
    if (!active) return;
    setAlarms((current) =>
      current.map((alarm) =>
        alarm.id === active.id
          ? { ...alarm, snoozeAt: undefined, targetAt: undefined, enabled: alarm.days.length > 0 ? alarm.enabled : false }
          : alarm,
      ),
    );
  }

  function snooze() {
    const active = ringingRef.current;
    stopSound();
    setRinging(undefined);
    if (!active) return;
    setAlarms((current) =>
      current.map((alarm) =>
        alarm.id === active.id
          ? { ...alarm, snoozeAt: snoozeUntil(Date.now()) }
          : alarm,
      ),
    );
  }

  async function enableAudio() {
    const Context = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) {
      setAudioStatus("当前浏览器不支持闹钟声音。");
      return;
    }
    try {
      audioContext.current ??= new Context();
      await audioContext.current.resume();
      const ready = audioContext.current.state === "running";
      setAudioReady(ready);
      setAudioStatus(ready ? "声音已授权，已播放试听提示音。" : "浏览器阻止了声音播放，请再次点击授权。");
      if (ready) beep();
      if ("Notification" in window && Notification.permission === "default") {
        await Notification.requestPermission();
      }
    } catch {
      setAudioReady(false);
      setAudioStatus("声音授权失败，请检查浏览器的自动播放权限。");
    }
  }

  useEffect(() => {
    const check = () => {
      const current = new Date(Date.now());
      setNow(current);
      if (ringingRef.current || Date.now() - lastChecked.current < 500) return;
      lastChecked.current = Date.now();
      const due = findDueAlarm(alarmsRef.current, current);
      if (!due) return;
      const today = dateKey(current);
      setAlarms((items) => items.map((alarm) => alarm.id === due.alarm.id ? { ...alarm, lastTriggered: today, targetAt: undefined, snoozeAt: undefined } : alarm));
      startRinging(due.alarm, due.missed);
    };
    const timer = window.setInterval(check, 1_000);
    let workerUrl: string | undefined;
    try {
      workerUrl = URL.createObjectURL(new Blob(["setInterval(() => postMessage(Date.now()), 1000);"], { type: "text/javascript" }));
      worker.current = new Worker(workerUrl);
      worker.current.onmessage = check;
    } catch { worker.current = undefined; }
    if (workerUrl) URL.revokeObjectURL(workerUrl);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    check();
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
      worker.current?.terminate();
      worker.current = undefined;
      stopSound();
      releaseWakeLock();
    };
  }, []);

  function addAlarm() {
    setAlarms((current) => [
      ...current,
      { id: crypto.randomUUID(), time, label: label.trim(), enabled: true, days },
    ]);
    setLabel("");
    setDays([]);
  }

  function addRelativeAlarm(minutes: number) {
    const target = new Date(Date.now() + minutes * 60_000);
    const targetTime = target.toTimeString().slice(0, 5);
    setAlarms((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        time: targetTime,
        label: `${minutes} 分钟后提醒`,
        enabled: true,
        days: [],
      },
    ]);
  }

  function updateAlarm(id: string, update: Partial<Alarm>) {
    setAlarms((current) => current.map((alarm) => (alarm.id === id ? { ...alarm, ...update } : alarm)));
  }

  const next = alarms
    .map((alarm) => ({ alarm, date: nextAlarmTime(alarm, now) }))
    .filter((item): item is { alarm: Alarm; date: Date } => Boolean(item.date))
    .sort((a, b) => a.date.getTime() - b.date.getTime())[0];

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Card shadow="sm" className="border border-default-200">
        <CardBody className="gap-5 p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm text-default-500">设备本地时间</p>
              <p className="text-4xl font-semibold tabular-nums tracking-tight text-foreground sm:text-5xl">{formatTime(now)}</p>
            </div>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <Button color={audioReady ? "success" : "primary"} variant={audioReady ? "flat" : "solid"} onPress={enableAudio}>
                {audioReady ? "声音已授权 · 点击试听" : "授权闹钟声音"}
              </Button>
              <p className="text-xs text-default-500">{audioStatus}</p>
            </div>
          </div>
          <Divider />
          <div className="rounded-large bg-primary-50 p-4 text-primary-700 dark:text-primary-300">
            <p className="text-sm font-medium">下一个闹钟</p>
            {next ? (
              <p className="mt-1 text-lg">{next.date.toLocaleString("zh-CN", { hour: "2-digit", minute: "2-digit", weekday: "short" })}{next.alarm.label ? ` · ${next.alarm.label}` : ""}</p>
            ) : (
              <p className="mt-1 text-sm">暂无已启用闹钟</p>
            )}
          </div>
        </CardBody>
      </Card>

      <Card shadow="sm" className="border border-default-200">
        <CardHeader className="pb-0"><h2 className="text-lg font-semibold">添加闹钟</h2></CardHeader>
        <CardBody className="gap-4">
          <div className="grid gap-3 sm:grid-cols-[150px_150px_1fr_auto]">
            <Select aria-label="小时" label="时间" selectedKeys={[time.slice(0, 2)]} onSelectionChange={(keys) => {
              const hour = [...keys][0];
              if (typeof hour === "string") setTime(`${hour}:${time.slice(3, 5)}`);
            }}>
              {hours.map((hour) => <SelectItem key={hour}>{hour} 时</SelectItem>)}
            </Select>
            <Select aria-label="分钟" label="分钟" selectedKeys={[time.slice(3, 5)]} onSelectionChange={(keys) => {
              const minute = [...keys][0];
              if (typeof minute === "string") setTime(`${time.slice(0, 2)}:${minute}`);
            }}>
              {minutes.map((minute) => <SelectItem key={minute}>{minute} 分</SelectItem>)}
            </Select>
            <Input aria-label="闹钟备注" label="备注（可选）" placeholder="例如：起床、开会" value={label} onValueChange={setLabel} />
            <Button color="primary" onPress={addAlarm}>添加闹钟</Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-default-500">快捷添加</span>
            {[15, 30, 60, 120].map((minutes) => (
              <Button key={minutes} size="sm" variant="flat" onPress={() => addRelativeAlarm(minutes)}>
                {minutes < 60 ? `${minutes} 分钟后` : `${minutes / 60} 小时后`}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {weekdays.map((day, index) => (
              <Checkbox key={day} isSelected={days.includes(index)} onValueChange={(selected) => setDays((current) => selected ? [...current, index] : current.filter((value) => value !== index))}>
                周{day}
              </Checkbox>
            ))}
          </div>
          <p className="text-xs text-default-500">不选重复日期表示仅提醒一次；浏览器需要保持打开，声音须先授权。</p>
        </CardBody>
      </Card>

      <Card shadow="sm" className="border border-default-200">
        <CardHeader className="justify-between pb-0">
          <h2 className="text-lg font-semibold">我的闹钟</h2>
          <Chip size="sm" variant="flat">{alarms.length} 个闹钟</Chip>
        </CardHeader>
        <CardBody className="gap-3">
          {alarms.length === 0 ? <p className="py-6 text-center text-sm text-default-500">还没有闹钟，添加一个开始使用。</p> : alarms.map((alarm) => (
            <div key={alarm.id} className="flex flex-col gap-3 rounded-large border border-default-200 p-4 sm:flex-row sm:items-center">
              <p className="text-2xl font-semibold tabular-nums">{alarm.time}</p>
              <div className="min-w-0 flex-1"><p className="truncate text-sm">{alarm.label || "闹钟提醒"}</p><p className="mt-1 text-xs text-default-500">{alarm.snoozeAt ? `贪睡至 ${formatTime(new Date(alarm.snoozeAt))}` : alarm.days.length ? `每周${alarm.days.map((day) => weekdays[day]).join("、")}` : "仅一次"}</p></div>
              <Switch size="sm" isSelected={alarm.enabled} onValueChange={(enabled) => updateAlarm(alarm.id, { enabled })}>启用</Switch>
              <Button size="sm" color="danger" variant="light" onPress={() => setAlarms((current) => current.filter((item) => item.id !== alarm.id))}>删除</Button>
            </div>
          ))}
        </CardBody>
      </Card>

      {ringing && (
        <Card className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md border-2 border-danger bg-background shadow-large">
          <CardBody className="items-center gap-3 text-center">
            <p className="text-sm text-danger">{missedRing ? "闹钟已错过，现在补响" : "时间到了"}</p><p className="text-4xl font-bold tabular-nums">{ringing.time}</p><p>{ringing.label || "闹钟提醒"}</p>
            <Progress isIndeterminate aria-label="闹钟正在响" color="danger" className="mt-1" />
            <div className="flex gap-3"><Button variant="flat" onPress={snooze}>贪睡 5 分钟</Button><Button color="danger" onPress={dismiss}>停止响铃</Button></div>
          </CardBody>
        </Card>
      )}
      <audio ref={fallbackAudio} src={beepWav} loop preload="auto" aria-hidden />
      {wakeLockActive && (
        <p className="text-center text-xs text-default-400">屏幕唤醒保持中（防休眠兜底已开启）</p>
      )}
    </div>
  );
}
