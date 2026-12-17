// Barras de uso no rodapé da lateral do herdr. Os dados vêm do serviço (GET /api/bars); aqui só se desenha.
// A URL dele e a lista de ícones estão no config.json que o herdr/preparar.js grava na pasta instalada.
import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, layout, readTextFile, theme } from "herdr";
import { rowsFrom } from "./logica.js";

const REFRESH_MS = 60_000;
const NARROW_PX = 160;
const ICON_PX = 14;

// `image` mantém as cores do SVG; `svg` tingiria com a cor do texto.
const icon = (name) => image(`mods/barras-uso/icones/${name}.svg`).w(ICON_PX).h(ICON_PX).flex_none();

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

const isNarrow = () => (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < NARROW_PX;

async function readConfig() {
  const raw = await readTextFile(`${appHome()}/mods/barras-uso/config.json`);
  if (!raw) throw new Error("config.json ausente: instale pelo herdr-setup");
  return JSON.parse(raw);
}

const levelColor = (t, level) => ({ ok: t.accent, warn: t.ansi3, crit: t.ansi1, none: t.dim })[level];

export default class UsageBars extends View {
  init(_props, cx) {
    this.rows = [];
    this.state = "loading";
    this.config = null;
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(REFRESH_MS, (cx) => this.refresh(cx));
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      try {
        this.config ??= await readConfig();
        const res = await fetch(`${this.config.url}/api/bars`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.rows = rowsFrom(await res.json(), Date.now(), this.config.icons);
        this.state = "ok";
      } catch {
        this.state = "offline";
      }
      cx.notify();
    });
  }

  bar(row, t) {
    const color = levelColor(t, row.level);
    return h_flex().flex_1().h(4).rounded(2).overflow_hidden().bg(t.raised)
      .when(row.fill > 0, (el) => el.child(div().h_full().flex_grow(row.fill).bg(color)))
      .when(row.fill < 100, (el) => el.child(div().h_full().flex_grow(100 - row.fill)));
  }

  render() {
    const t = theme();
    const root = v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).justify_center();
    const narrow = isNarrow();

    if (this.state !== "ok") {
      const text = this.state === "offline" ? "offline" : "…";
      return root.items_center().text_size(11).text_color(t.dim)
        .child(div().id("usage-state").when(narrow, (el) => el.tooltip("serviço de uso offline")).child(narrow ? "—" : `uso: ${text}`));
    }

    if (narrow) {
      return root.px(8).gap(3).children(this.rows.filter((row) => !row.title).map((row) => this.narrowRow(row, t)));
    }
    return root.px(14).gap(1).text_size(11).children(this.rows.map((row) => this.wideRow(row, t)));
  }

  narrowRow(row, t) {
    if (row.warning) {
      return h_flex().id(row.key).h(16).items_center().justify_center().tooltip(row.tooltip)
        .child(h_flex().size(14).rounded(7).items_center().justify_center().bg(levelColor(t, row.level))
          .text_size(11).font_bold().text_color(t.chrome).child("!"));
    }
    return h_flex().id(row.key).h(6).items_center().tooltip(row.tooltip).child(this.bar(row, t));
  }

  wideRow(row, t) {
    if (row.title) {
      return h_flex().id(row.key).h(16).gap(4).items_center().font_semibold().text_color(t.foreground)
        .when(row.icon, (el) => el.child(icon(row.icon)))
        .child(row.title);
    }
    if (row.warning) {
      return h_flex().id(row.key).h(17).gap(6).items_center().tooltip(row.tooltip).text_color(levelColor(t, row.level))
        .child(div().flex_1().min_w_0().truncate().child(row.warning))
        .child(div().flex_none().child(row.since));
    }
    return h_flex().id(row.key).h(17).gap(6).items_center().tooltip(row.tooltip)
      .child(h_flex().w(52).flex_none().gap(4).items_center().text_color(row.active ? t.foreground : t.muted)
        .when(row.icon, (el) => el.child(icon(row.icon)))
        .child(div().min_w_0().truncate().child(row.account)))
      .child(div().w(22).flex_none().text_color(t.dim).child(row.kind))
      .child(this.bar(row, t))
      .child(h_flex().w(30).flex_none().justify_end().text_color(row.level === "none" ? t.dim : t.foreground).child(row.pctText))
      .child(h_flex().w(56).flex_none().justify_end().text_color(t.dim).child(row.reset));
  }
}
