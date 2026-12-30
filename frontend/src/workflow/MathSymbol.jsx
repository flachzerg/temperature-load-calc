import React from "react";

const COMMANDS = new Map([
  ["delta", "δ"], ["lambda", "λ"], ["varepsilon", "ϵ"], ["epsilon", "ε"],
  ["eta", "η"], ["tau", "τ"], ["Delta", "Δ"], ["Sigma", "Σ"], ["Phi", "Φ"], ["sum", "∑"],
]);

/** Return a safe presentation label without internal separators or middle dots. @param {unknown} value @returns {string} */
export function cleanDisplayLabel(value) {
  return String(value ?? "").replace(/\u00b7/g, "×").replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

/** Read one braced group or a single expression token. @param {string} source @param {number} start @returns {{value:string,end:number}} */
function readGroup(source, start) {
  if (source[start] !== "{") return {value: source[start] || "", end: start + 1};
  let depth = 1;
  let end = start + 1;
  while (end < source.length && depth) {
    if (source[end] === "{") depth += 1;
    else if (source[end] === "}") depth -= 1;
    end += 1;
  }
  return {value: source.slice(start + 1, Math.max(start + 1, end - 1)), end};
}

/** Read a compact subscript or superscript token such as `wall` or `0`. @param {string} source @param {number} start @returns {{value:string,end:number,grouped:boolean}} */
function readScript(source, start) {
  if (source[start] === "{") return {...readGroup(source, start), grouped: true};
  const match = source.slice(start).match(/^[A-Za-z0-9]+/);
  if (!match) return {value: source[start] || "", end: start + 1, grouped: false};
  return {value: match[0], end: start + match[0].length, grouped: false};
}

/** Turn a short expression into presentation MathML elements. @param {string} source @param {string} prefix @returns {React.ReactNode[]} */
function parseMath(source, prefix = "m") {
  const result = [];
  let index = 0;
  let serial = 0;
  const nextKey = () => `${prefix}-${serial++}`;
  const append = element => result.push(element);
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) {
      let end = index + 1;
      while (end < source.length && /\s/.test(source[end])) end += 1;
      append(<mspace key={nextKey()} width=".25em"/>);
      index = end;
      continue;
    }
    if (char === "\\") {
      const match = source.slice(index + 1).match(/^[A-Za-z]+/);
      if (!match) {
        append(<mo key={nextKey()}>\\</mo>);
        index += 1;
        continue;
      }
      const command = match[0];
      index += command.length + 1;
      if (command === "mathrm" || command === "text") {
        const group = readGroup(source, index);
        const children = command === "text" ? cleanDisplayLabel(group.value) : parseMath(group.value, nextKey());
        append(command === "text" ? <mtext key={nextKey()}>{children}</mtext>
          : <mstyle key={nextKey()} mathvariant="normal"><mrow>{children}</mrow></mstyle>);
        index = group.end;
        continue;
      }
      if (command === "frac") {
        const numerator = readGroup(source, index);
        const denominator = readGroup(source, numerator.end);
        append(<mfrac key={nextKey()}><mrow>{parseMath(numerator.value, nextKey())}</mrow>
          <mrow>{parseMath(denominator.value, nextKey())}</mrow></mfrac>);
        index = denominator.end;
        continue;
      }
      const value = COMMANDS.get(command) || command;
      append(<mi key={nextKey()}>{value}</mi>);
      continue;
    }
    if (char === "_" || char === "^") {
      const group = readScript(source, index + 1);
      const child = group.grouped ? <mrow>{parseMath(group.value, nextKey())}</mrow>
        : <mi mathvariant="normal">{cleanDisplayLabel(group.value)}</mi>;
      const previous = result.pop();
      if (!previous) {
        index = group.end;
        continue;
      }
      if (previous?.type === "msub" && char === "^") {
        append(<msubsup key={nextKey()}>{previous.props.children[0]}{previous.props.children[1]}{child}</msubsup>);
      } else if (char === "_") {
        append(<msub key={nextKey()}>{previous}{child}</msub>);
      } else {
        append(<msup key={nextKey()}>{previous}{child}</msup>);
      }
      index = group.end;
      continue;
    }
    if (/\d/.test(char)) {
      const match = source.slice(index).match(/^\d+(?:\.\d+)?/)[0];
      append(<mn key={nextKey()}>{match}</mn>);
      index += match.length;
      continue;
    }
    if (/[A-Za-z]/.test(char) || /[α-ωΑ-ΩδΔλϵετΣΦ∑]/.test(char)) {
      append(<mi key={nextKey()}>{char}</mi>);
      index += 1;
      continue;
    }
    const operator = char === "*" || char === "\u00b7" ? "×" : char;
    append(<mo key={nextKey()}>{operator}</mo>);
    index += 1;
  }
  return result;
}

/** Render a symbol or formula as native MathML while keeping ordinary labels in normal text. @param {{text:unknown,inline?:boolean,className?:string}} props @returns {React.ReactElement|null} */
export function MathSymbol({text, inline = true, className}) {
  if (text == null || text === "") return null;
  const raw = String(text).replace(/\u00b7/g, "×");
  const mathematical = /\\(?:delta|lambda|varepsilon|epsilon|tau|Delta|Sigma|Phi|sum|mathrm|text|frac)|[_^]|[A-Za-zα-ωΑ-ΩδΔλϵετΣΦ∑]|[=+\-*/]/.test(raw);
  const classes = ["math-symbol", className].filter(Boolean).join(" ");
  if (!mathematical) return <span className={className}>{cleanDisplayLabel(raw)}</span>;
  return <math className={classes || undefined} display={inline ? undefined : "block"}
    aria-label={cleanDisplayLabel(raw)}><mrow>{parseMath(raw)}</mrow></math>;
}

