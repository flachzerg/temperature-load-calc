import React from "react";
import {WorkflowSelect} from "../../workflow/Select";

/** Resolve a foreign key to the stable ID of an available entity. @param {object} props */
export function EntityReference({field, project, value, onChange, ...props}) {
  const rows = project.model[field.ref ?? field.entity_type ?? field.target] || [];
  const options = rows.map(row => ({value: row.id, label: row.name || row.label || row.id}));
  if (field.required === false) options.unshift({value: "", label: "无"});
  return <WorkflowSelect compact {...props} value={value} options={options}
    onChange={id => onChange(id || null)} placeholder={value ? "引用缺失 / " + value : "请选择"}/>;
}
