import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Checkbox,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  Select,
  SelectItem,
  Slider,
  Textarea,
} from "@heroui/react";
import {
  defaults,
  fonts,
  frame,
  pageList,
  presets,
  ranges,
  stages,
  targetsFor,
  variables,
} from "./layers";
import type { Asset, Layer, Scene, Watermark } from "./layers";
import type { PageGeometry } from "./scan";

function Numeric({
  label,
  value,
  min,
  max,
  update,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  update: (v: number) => void;
}) {
  const [input, setInput] = useState<string>();
  return (
    <Input
      type="number"
      size="sm"
      label={label}
      min={min}
      max={max}
      step="any"
      value={input ?? String(+value.toFixed(2))}
      onValueChange={(s) => {
        setInput(s);
        if (s && Number(s) >= min && Number(s) <= max) update(Number(s));
      }}
      onBlur={() => setInput(undefined)}
    />
  );
}
function Choice<T extends string>({
  label,
  value,
  options,
  update,
}: {
  label: string;
  value: T;
  options: Record<T, string>;
  update: (v: T) => void;
}) {
  return (
    <Select
      label={label}
      size="sm"
      selectedKeys={[value]}
      disallowEmptySelection
      onSelectionChange={(keys) => update(Array.from(keys)[0] as T)}
    >
      {(Object.keys(options) as T[]).map((k) => (
        <SelectItem key={k}>{options[k]}</SelectItem>
      ))}
    </Select>
  );
}

type Props = {
  layer: Layer;
  scene: Scene;
  current: number;
  geo: PageGeometry;
  dpi: number;
  patch: (patch: Partial<Watermark>) => void;
  update: (layer: Layer) => void;
  split: () => void;
  image: () => void;
  save: (asset: Asset) => void;
  order: (step: number) => void;
  onRangePending: (pending: boolean) => void;
};

const densities = [
  { label: "疏", gapX: 60, gapY: 70 },
  { label: "适中", gapX: defaults.gapX, gapY: defaults.gapY },
  { label: "密", gapX: 10, gapY: 16 },
];
const anchors = [
  "左上",
  "顶部",
  "右上",
  "靠左",
  "居中",
  "靠右",
  "左下",
  "底部",
  "右下",
];
const orderActions = [
  { label: "置底", step: -Infinity },
  { label: "下移", step: -1 },
  { label: "上移", step: 1 },
  { label: "置顶", step: Infinity },
];

function WatermarkContent({
  layer,
  patch,
  update,
  image,
  pending,
}: Pick<Props, "layer" | "patch" | "update" | "image"> & { pending: boolean }) {
  const s = layer.style;
  const graphic = layer.asset.graphic;
  const text = useRef<HTMLTextAreaElement>(null);
  const [overLimit, setOverLimit] = useState(false);
  const maxLength = 500;

  function insertVariable(variable: string) {
    const node = text.current;
    if (!node) return;
    const { selectionStart: start, selectionEnd: end } = node;
    const token = `{${variable}}`;
    if (s.text.length - (end - start) + token.length > maxLength) {
      setOverLimit(true);
      return;
    }
    setOverLimit(false);
    patch({ text: s.text.slice(0, start) + token + s.text.slice(end) });
    requestAnimationFrame(() => {
      node.focus({ preventScroll: true });
      node.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <Textarea
        ref={text}
        size="sm"
        label="水印文字"
        minRows={2}
        maxRows={4}
        maxLength={maxLength}
        placeholder={graphic ? "可选，添加后与图片组合" : "支持多行和动态变量"}
        value={s.text}
        isInvalid={overLimit}
        errorMessage={`插入后超过 ${maxLength} 字，请先删减文字。`}
        onValueChange={(value) => {
          setOverLimit(false);
          patch({ text: value });
        }}
      />
      <div className="flex flex-wrap items-center gap-1">
        <Dropdown shouldBlockScroll={false}>
          <DropdownTrigger>
            <Button size="sm" variant="flat">
              水印模板
            </Button>
          </DropdownTrigger>
          <DropdownMenu
            aria-label="水印模板"
            onAction={(key) => {
              const { scope, range, ...style } = {
                ...defaults,
                ...presets[String(key)],
              };
              patch(style);
              setOverLimit(false);
            }}
          >
            {Object.keys(presets).map((key) => (
              <DropdownItem key={key}>{key}</DropdownItem>
            ))}
          </DropdownMenu>
        </Dropdown>
        <Dropdown shouldBlockScroll={false}>
          <DropdownTrigger>
            <Button size="sm" variant="light" color="primary">
              插入变量
            </Button>
          </DropdownTrigger>
          <DropdownMenu
            aria-label="插入变量"
            onAction={(key) => insertVariable(String(key))}
          >
            {variables.map((variable) => (
              <DropdownItem key={variable}>{variable}</DropdownItem>
            ))}
          </DropdownMenu>
        </Dropdown>
        <Button size="sm" variant="light" isDisabled={pending} onPress={image}>
          {graphic ? "替换图片" : "组合图片 / Logo"}
        </Button>
        {graphic && (
          <Button
            size="sm"
            variant="light"
            onPress={() =>
              update({
                ...layer,
                asset: { ...layer.asset, graphic: undefined },
              })
            }
          >
            移除图片
          </Button>
        )}
      </div>
      {s.text.includes("{自定义内容}") && (
        <Input
          label="自定义内容"
          size="sm"
          value={s.custom}
          maxLength={100}
          onValueChange={(custom) => patch({ custom })}
        />
      )}
      {s.text && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Choice
              label="字体"
              options={fonts}
              value={s.font}
              update={(font) => patch({ font })}
            />
            <Numeric
              label="字号 pt"
              min={6}
              max={150}
              value={s.pt}
              update={(pt) => patch({ pt })}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2">
              文字颜色
              <input
                type="color"
                className="h-8 w-10 cursor-pointer"
                value={s.color}
                onChange={(e) => patch({ color: e.target.value })}
              />
            </label>
            <Checkbox
              size="sm"
              isSelected={s.bold}
              onValueChange={(bold) => patch({ bold })}
            >
              加粗
            </Checkbox>
            <Checkbox
              size="sm"
              isSelected={s.italic}
              onValueChange={(italic) => patch({ italic })}
            >
              斜体
            </Checkbox>
          </div>
        </>
      )}
    </div>
  );
}

function PageScope({
  layer,
  sheets,
  current,
  patch,
  split,
  draft,
  setDraft,
}: Pick<Props, "layer" | "current" | "patch" | "split"> & {
  sheets: Scene["sheets"];
  draft: string | undefined;
  setDraft: (draft: string | undefined) => void;
}) {
  const { scope, range } = layer.style;
  const pending = draft !== undefined;
  const custom = pending || scope === "custom";
  const valid = useMemo(() => {
    if (!draft?.trim()) return false;
    return (
      targetsFor(
        { ...defaults, scope: "custom", range: draft },
        sheets,
        current,
      ).size > 0
    );
  }, [draft, sheets, current]);

  function apply() {
    if (draft === undefined || !valid) return;
    patch({ scope: "custom", range: draft });
    setDraft(undefined);
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-32 flex-1">
          <Choice
            label="应用范围"
            options={ranges}
            value={custom ? "custom" : scope}
            update={(next) => {
              if (next === "custom") {
                if (!custom) setDraft("");
              } else {
                setDraft(undefined);
                if (next !== scope) patch({ scope: next, range: "" });
              }
            }}
          />
        </div>
        <Button
          variant="flat"
          size="sm"
          isDisabled={
            pending ||
            !layer.targets.has(sheets[current].page) ||
            layer.targets.size < 2
          }
          onPress={split}
        >
          仅调整此页
        </Button>
      </div>
      {custom && (
        <>
          <Input
            label="自定义页码"
            placeholder="如 1,3,5-8"
            size="sm"
            value={draft ?? range}
            maxLength={200}
            onValueChange={(value) =>
              setDraft(
                scope === "custom" && value === range ? undefined : value,
              )
            }
            onKeyDown={(e) => {
              if (e.key === "Enter" || (e.key === "Escape" && pending)) {
                e.preventDefault();
                e.stopPropagation();
                if (e.key === "Enter") apply();
                else setDraft(undefined);
              }
            }}
            isInvalid={pending && draft !== "" && !valid}
            errorMessage={`请输入 1 至 ${sheets.length} 内的页码或范围，如 1,3,5-8。`}
          />
          {pending && (
            <div className="flex flex-wrap items-center gap-2">
              <p
                className="flex-1 text-xs text-warning-700 dark:text-warning-400"
                role="status"
              >
                页码范围尚未应用，请应用或取消后再导出。
              </p>
              <Button
                size="sm"
                variant="light"
                onPress={() => setDraft(undefined)}
              >
                取消
              </Button>
              <Button
                size="sm"
                color="primary"
                isDisabled={!valid}
                onPress={apply}
              >
                应用
              </Button>
            </div>
          )}
        </>
      )}
      <p className="break-words text-xs text-default-500">
        已应用：第 {pageList(layer, sheets)} 页 · 添加页面时不会扩大范围
      </p>
    </div>
  );
}

export function Properties({
  layer,
  scene,
  current,
  geo,
  dpi,
  patch,
  update,
  split,
  image,
  save,
  order,
  onRangePending,
}: Props) {
  const s = layer.style;
  const g = layer.asset.graphic;
  const wm = layer.asset.kind === "image" || layer.asset.kind === "template";
  const [draft, setRangeDraft] = useState<string>();
  const pending = draft !== undefined;
  function setDraft(value: string | undefined) {
    setRangeDraft(value);
    onRangePending(value !== undefined);
  }
  useEffect(() => () => onRangePending(false), [onRangePending]);

  const f = frame(geo, s.stage);
  const w = (f.w * 25.4) / dpi;
  const h = (f.h * 25.4) / dpi;
  const halfW = g
    ? s.width / 2
    : Math.min(w * 0.25, s.text.length * s.pt * 0.09);
  const halfH = g ? (halfW * g.height) / g.width : s.pt * 0.22;
  const x = Math.min(0.5, (halfW + 5) / w);
  const y = Math.min(0.5, (halfH + 5) / h);

  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <div className="flex flex-wrap gap-1">
        <Button
          size="sm"
          variant="flat"
          isDisabled={pending}
          onPress={() => update({ ...layer, locked: !layer.locked })}
        >
          {layer.locked ? "解除锁定" : "锁定"}
        </Button>
        <Button
          size="sm"
          variant="flat"
          isDisabled={pending}
          onPress={() => update({ ...layer, hidden: !layer.hidden })}
        >
          {layer.hidden ? "显示" : "隐藏"}
        </Button>
        <Button
          size="sm"
          variant="flat"
          color="primary"
          isDisabled={pending}
          onPress={() =>
            save(
              wm
                ? {
                    name: layer.asset.name,
                    kind: "template",
                    template: s,
                    graphic: g,
                  }
                : layer.asset,
            )
          }
        >
          {wm ? "保存为模板" : "保存素材"}
        </Button>
      </div>
      {layer.locked ? (
        <p>已锁定，解锁后可调整。</p>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-default-600">
              {wm ? "水印快调" : "签章快调"}
            </h3>
            {wm && (
              <>
                <WatermarkContent
                  layer={layer}
                  patch={patch}
                  update={update}
                  image={image}
                  pending={pending}
                />
                <Choice
                  label="水印布局"
                  options={{ single: "单个", tile: "平铺", count: "指定数量" }}
                  value={s.pattern}
                  update={(pattern) => patch({ pattern, x: 0.5, y: 0.5 })}
                />
                {s.pattern === "tile" && (
                  <div
                    className="flex flex-wrap items-center gap-1"
                    role="group"
                    aria-label="平铺密度"
                  >
                    <span className="me-1 text-xs text-default-600">密度</span>
                    {densities.map(({ label, gapX, gapY }) => {
                      const selected = s.gapX === gapX && s.gapY === gapY;
                      return (
                        <Button
                          key={label}
                          size="sm"
                          className="min-w-0 px-3"
                          color={selected ? "primary" : "default"}
                          variant="flat"
                          aria-pressed={selected}
                          onPress={() => patch({ gapX, gapY })}
                        >
                          {label}
                        </Button>
                      );
                    })}
                  </div>
                )}
                {s.pattern === "count" && (
                  <Numeric
                    label="水印数量"
                    min={1}
                    max={100}
                    value={s.count}
                    update={(count) => patch({ count: Math.round(count) })}
                  />
                )}
              </>
            )}
            {g && (
              <div className="grid grid-cols-2 gap-2">
                <Numeric
                  label="图片宽 mm"
                  min={1}
                  max={400}
                  value={s.width}
                  update={(width) => patch({ width })}
                />
                <Numeric
                  label="等比高 mm"
                  min={g.height / g.width}
                  max={(400 * g.height) / g.width}
                  value={(s.width * g.height) / g.width}
                  update={(v) =>
                    patch({
                      width: Math.min(
                        400,
                        Math.max(1, (v * g.width) / g.height),
                      ),
                    })
                  }
                />
              </div>
            )}
            <Slider
              size="sm"
              label="不透明度 %"
              minValue={1}
              maxValue={100}
              value={s.opacity}
              onChange={(v) => patch({ opacity: Number(v) })}
            />
            <Slider
              size="sm"
              label="旋转角度 °"
              minValue={-180}
              maxValue={180}
              value={s.angle}
              onChange={(v) => patch({ angle: Number(v) })}
            />
            <PageScope
              layer={layer}
              sheets={scene.sheets}
              current={current}
              patch={patch}
              split={split}
              draft={draft}
              setDraft={setDraft}
            />
          </div>
          {s.pattern === "single" &&
            (halfW > Math.min(s.x, 1 - s.x) * w ||
              halfH > Math.min(s.y, 1 - s.y) * h) && (
              <p className="text-xs text-warning-700 dark:text-warning-400">
                图层可能超出纸张，请缩小或移回中心。
              </p>
            )}
          <details className="rounded-lg border border-default-200">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
              {wm ? "水印高级设置" : "签章高级设置"}
            </summary>
            <div className="flex flex-col gap-3 px-3 pb-3">
              {wm && s.text && (
                <div className="grid grid-cols-2 gap-2">
                  <Choice
                    label="对齐"
                    options={{
                      left: "左对齐",
                      center: "居中",
                      right: "右对齐",
                    }}
                    value={s.align}
                    update={(align) => patch({ align })}
                  />
                  <Numeric
                    label="行距"
                    min={1}
                    max={3}
                    value={s.leading}
                    update={(leading) => patch({ leading })}
                  />
                </div>
              )}
              {wm && s.pattern === "tile" && (
                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-2">
                    <Numeric
                      label="水平间距 mm"
                      min={1}
                      max={200}
                      value={s.gapX}
                      update={(gapX) => patch({ gapX })}
                    />
                    <Numeric
                      label="垂直间距 mm"
                      min={1}
                      max={200}
                      value={s.gapY}
                      update={(gapY) => patch({ gapY })}
                    />
                  </div>
                  <Checkbox
                    size="sm"
                    isSelected={s.stagger}
                    onValueChange={(stagger) => patch({ stagger })}
                  >
                    错行排列
                  </Checkbox>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="grid grid-cols-3 gap-1"
                  role="group"
                  aria-label="快速定位"
                >
                  {anchors.map((title, i) => (
                    <Button
                      size="sm"
                      isIconOnly
                      key={title}
                      aria-label={title}
                      title={title}
                      variant="flat"
                      onPress={() =>
                        patch({
                          x: [x, 0.5, 1 - x][i % 3],
                          y: [y, 0.5, 1 - y][Math.floor(i / 3)],
                        })
                      }
                    >
                      {"↖↑↗←·→↙↓↘"[i]}
                    </Button>
                  ))}
                </div>
                <div className="flex min-w-24 flex-1 flex-col gap-1">
                  <Numeric
                    label="中心距左 mm"
                    min={0}
                    max={w}
                    value={w * s.x}
                    update={(v) => patch({ x: v / w })}
                  />
                  <Numeric
                    label="中心距上 mm"
                    min={0}
                    max={h}
                    value={h * s.y}
                    update={(v) => patch({ y: v / h })}
                  />
                </div>
              </div>
              <Choice
                label="叠加方式"
                options={stages}
                value={s.stage}
                update={(stage) => patch({ stage })}
              />
              <div className="flex flex-col gap-1">
                <p className="text-xs text-default-500">
                  同一叠加方式内调整顺序
                </p>
                <div className="flex flex-wrap gap-1">
                  {orderActions.map(({ label, step }) => (
                    <Button
                      size="sm"
                      variant="flat"
                      className="flex-1 min-w-0 px-2"
                      key={label}
                      onPress={() => order(step)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
