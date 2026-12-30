import React, {useState} from "react";
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Input, Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
  Tabs, TabsContent, TabsList, TabsTrigger,
} from "@/design-system/index.js";
import {locate, numeric} from "./model";

/** One numeric cell bound to a structure path. */
function Num({value, onChange, label, name, step = "any", className = "w-24"}) {
  return <Input type="number" step={step} name={name} aria-label={label} className={className + " h-8"}
    value={Number.isFinite(value) ? String(value) : ""}
    onChange={(event) => onChange(Number(event.target.value))} />;
}

function Cell({children, className = ""}) {
  return <TableCell className={"px-1.5 py-1 align-middle " + className}>{children}</TableCell>;
}

function Head({children, className = ""}) {
  return <TableHead scope="col" className={"px-1.5 py-1.5 text-left text-xs font-medium text-muted-foreground " + className}>{children}</TableHead>;
}

/**
 * Edit the per-frame structure inputs of requirement 1205.
 * @param {object} props Dialog state, the active zone path and the project editor.
 * @returns {React.JSX.Element|null} The dialog, or null when the zone has no structure block.
 */
export function StructureDialog({open, onClose, zonePath, editor}) {
  const base = [...zonePath, "wall", "structure"];
  const structure = locate(editor.project, base);
  if (!structure) return null;
  const set = (path, value) => editor.change([...base, ...path], value);
  const update = (group, index, field, value) =>
    set([group], structure[group].map((item, position) => position === index ? {...item, [field]: value} : item));
  const remove = (group, index) => set([group], structure[group].filter((_, position) => position !== index));
  const addBand = () => set(["bands"], [...structure.bands, {
    id: "band" + (structure.bands.length + 1), name: "新分带", area_m2: 1,
    skin_insulation_m: 0.0254, frame_insulation_m: 0.0127,
  }]);
  const addFrame = () => set(["frames"], [...structure.frames, {
    id: "new", count: 1, height_m: 0.0648, thickness_m: 0.0016, perimeter_m: 3.6,
  }]);

  return <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent className="max-w-4xl">
      <DialogHeader>
        <DialogTitle>结构参数 / 隔框与长桁</DialogTitle>
        <DialogDescription>
          按框号与分带输入几何和隔热层厚度；气隙按 68 mm 总深自动判定，无气隙时隔热层按剩余空间压缩。
        </DialogDescription>
      </DialogHeader>
      <Tabs defaultValue="frames" className="min-w-0">
        <TabsList className="flex flex-wrap">
          <TabsTrigger value="frames">隔框</TabsTrigger>
          <TabsTrigger value="stringers">长桁</TabsTrigger>
          <TabsTrigger value="bands">分带与面积</TabsTrigger>
          <TabsTrigger value="materials">材料与夹层</TabsTrigger>
        </TabsList>

        <TabsContent value="frames" className="mt-3 max-h-[52vh] overflow-auto">
          <Table className="w-full text-sm">
            <TableHeader><TableRow>
              <Head>框号</Head><Head>道数</Head><Head>框高 m</Head><Head>框厚 m</Head>
              <Head>周向长度 m</Head><Head className="w-16"></Head>
            </TableRow></TableHeader>
            <TableBody>
              {structure.frames.map((frame, index) => <TableRow key={index} className="border-t">
                <Cell><Input className="h-8 w-20" value={frame.id} aria-label={"第 " + (index + 1) + " 道框号"}
                  onChange={(event) => update("frames", index, "id", event.target.value)} /></Cell>
                <Cell><Num className="w-16" step="1" name={"frame-count-" + index} value={frame.count} label="道数"
                  onChange={(value) => update("frames", index, "count", Math.max(1, Math.round(value)))} /></Cell>
                <Cell><Num className="w-24" value={frame.height_m} label="框高"
                  onChange={(value) => update("frames", index, "height_m", value)} /></Cell>
                <Cell><Num className="w-24" value={frame.thickness_m} label="框厚"
                  onChange={(value) => update("frames", index, "thickness_m", value)} /></Cell>
                <Cell><Num className="w-24" value={frame.perimeter_m} label="周向长度"
                  onChange={(value) => update("frames", index, "perimeter_m", value)} /></Cell>
                <Cell><Button type="button" size="sm" variant="ghost" onClick={() => remove("frames", index)}>删除</Button></Cell>
              </TableRow>)}
            </TableBody>
          </Table>
          <Button type="button" size="sm" variant="outline" className="mt-3" onClick={addFrame}>添加隔框</Button>
        </TabsContent>

        <TabsContent value="stringers" className="mt-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">根数
              <Num value={structure.stringers.count} step="1" label="长桁根数"
                onChange={(value) => set(["stringers", "count"], Math.max(0, Math.round(value)))} />
            </label>
            <label className="grid gap-1 text-sm">单根长度 m
              <Num value={structure.stringers.length_m} label="长桁长度"
                onChange={(value) => set(["stringers", "length_m"], value)} />
            </label>
            <label className="grid gap-1 text-sm">桁高 m
              <Num value={structure.stringers.height_m} label="桁高"
                onChange={(value) => set(["stringers", "height_m"], value)} />
            </label>
            <label className="grid gap-1 text-sm">桁厚 m
              <Num value={structure.stringers.thickness_m} label="桁厚"
                onChange={(value) => set(["stringers", "thickness_m"], value)} />
            </label>
          </div>
        </TabsContent>

        <TabsContent value="bands" className="mt-3 max-h-[52vh] overflow-auto">
          <Table className="w-full text-sm">
            <TableHeader><TableRow>
              <Head>标识</Head><Head>名称</Head><Head>蒙皮面积 m²</Head>
              <Head>蒙皮侧隔热层 m</Head><Head>框桁侧隔热层 m</Head><Head className="w-16"></Head>
            </TableRow></TableHeader>
            <TableBody>
              {structure.bands.map((band, index) => <TableRow key={index} className="border-t">
                <Cell><Input className="h-8 w-20" value={band.id} aria-label="分带标识"
                  onChange={(event) => update("bands", index, "id", event.target.value)} /></Cell>
                <Cell><Input className="h-8 w-32" value={band.name || ""} aria-label="分带名称"
                  onChange={(event) => update("bands", index, "name", event.target.value)} /></Cell>
                <Cell><Num name={"band-area-" + index} value={band.area_m2} label="蒙皮面积"
                  onChange={(value) => update("bands", index, "area_m2", value)} /></Cell>
                <Cell><Num value={band.skin_insulation_m} label="蒙皮侧隔热层"
                  onChange={(value) => update("bands", index, "skin_insulation_m", value)} /></Cell>
                <Cell><Num value={band.frame_insulation_m} label="框桁侧隔热层"
                  onChange={(value) => update("bands", index, "frame_insulation_m", value)} /></Cell>
                <Cell><Button type="button" size="sm" variant="ghost" onClick={() => remove("bands", index)}>删除</Button></Cell>
              </TableRow>)}
            </TableBody>
          </Table>
          <Button type="button" size="sm" variant="outline" className="mt-3" onClick={addBand}>添加分带</Button>
        </TabsContent>

        <TabsContent value="materials" className="mt-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">蒙皮至装饰板深度 m
              <Num value={structure.depth_m} label="总深度" onChange={(value) => set(["depth_m"], value)} />
            </label>
            <label className="grid gap-1 text-sm">隔热层导热系数 W/(m K)
              <Num value={structure.insulation.conductivity_w_m_k} label="隔热层导热系数"
                onChange={(value) => set(["insulation", "conductivity_w_m_k"], value)} />
            </label>
            <label className="grid gap-1 text-sm">蒙皮厚度 m
              <Num value={structure.skin.thickness_m} label="蒙皮厚度"
                onChange={(value) => set(["skin", "thickness_m"], value)} />
            </label>
            <label className="grid gap-1 text-sm">蒙皮导热系数 W/(m K)
              <Num value={structure.skin.conductivity_w_m_k} label="蒙皮导热系数"
                onChange={(value) => set(["skin", "conductivity_w_m_k"], value)} />
            </label>
            <label className="grid gap-1 text-sm">内装饰板厚度 m
              <Num value={structure.liner.thickness_m} label="装饰板厚度"
                onChange={(value) => set(["liner", "thickness_m"], value)} />
            </label>
            <label className="grid gap-1 text-sm">内装饰板导热系数 W/(m K)
              <Num value={structure.liner.conductivity_w_m_k} label="装饰板导热系数"
                onChange={(value) => set(["liner", "conductivity_w_m_k"], value)} />
            </label>
            <label className="grid gap-1 text-sm">气隙热侧发射率
              <Num value={structure.gap?.emissivity_hot ?? 0.55} label="热侧发射率"
                onChange={(value) => set(["gap", "emissivity_hot"], value)} />
            </label>
            <label className="grid gap-1 text-sm">气隙冷侧发射率
              <Num value={structure.gap?.emissivity_cold ?? 0.75} label="冷侧发射率"
                onChange={(value) => set(["gap", "emissivity_cold"], value)} />
            </label>
          </div>
        </TabsContent>
      </Tabs>
      <DialogFooter>
        <Button type="button" onClick={onClose}>完成</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

/**
 * Wall tab card: summary of the structure inputs plus the dialog trigger.
 * @param {object} props Bound editor and the active zone.
 * @returns {React.JSX.Element} Summary card with the parameter dialog.
 */
export function WallStructureSection({editor, zone, zonePath}) {
  const [open, setOpen] = useState(false);
  const structure = locate(editor.project, [...zonePath, "wall", "structure"]);
  if (!structure) return null;
  const area = structure.bands.reduce((sum, band) => sum + (band.area_m2 || 0), 0);
  const frames = structure.frames.reduce((sum, frame) => sum + (frame.count || 1), 0);
  return <div className="grid gap-3">
    <div className="grid gap-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-sm">
      <div className="flex flex-wrap gap-x-6 gap-y-1">
        <span>分带 <b>{structure.bands.length}</b> 段</span>
        <span>蒙皮面积 <b>{numeric(area, 2)}</b> m²</span>
        <span>隔框 <b>{frames}</b> 道</span>
        <span>长桁 <b>{structure.stringers.count}</b> 根 × {numeric(structure.stringers.length_m, 2)} m</span>
        <span>总深 <b>{numeric(structure.depth_m * 1000, 0)}</b> mm</span>
      </div>
      <p className="text-xs text-muted-foreground">
        气隙按 68 mm 减框（桁）高与隔热层厚度判定；为负时隔热层压缩至剩余空间。
      </p>
    </div>
    <div>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}
        aria-label={"打开结构参数 / " + zone.name}>结构参数 / 按框号输入</Button>
    </div>
    <StructureDialog {...{open, zonePath, editor}} onClose={() => setOpen(false)} />
  </div>;
}
