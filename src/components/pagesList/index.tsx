import { useEffect, useState, type MouseEventHandler } from "react";
import type { Page } from "../../utils/settings";
import Button from "../button";
import PageContextMenu from "../pageContextMenu";
import CollapseArrow from "../icons/CollapseArrow";
import Pause from "../icons/Pause";
import { cx } from "../../utils/cx";
import "./index.css";
import {
  useSettingsState,
  useSettingsActions,
} from "../../context/settingsContext";
import {
  getUiPreference,
  setUiPreference,
} from "../../utils/storage/uiPreferences";
import { PAGES_LIST_COLLAPSED_KEY } from "../../constants";

export const PagesList = () => {
  const { pages, currentPage } = useSettingsState();
  const { addPage, changeSelectedPage } = useSettingsActions();
  const [collapsed, setCollapsed] = useState(() =>
    getUiPreference(PAGES_LIST_COLLAPSED_KEY, false)
  );
  const [contextMenu, setContextMenu] = useState<{
    pageId: number;
    x: number;
    y: number;
  } | null>(null);
  // Looked up live from `pages` (rather than snapshotting the page object at
  // right-click time) so the menu's toggle buttons reflect the latest
  // paused/keepEnabled state after a click - otherwise a second click would
  // toggle from the stale pre-click value instead of the current one.
  const contextMenuPage = contextMenu
    ? pages.find((page) => page.id === contextMenu.pageId)
    : undefined;

  const handleAddPage = () => {
    addPage({
      id: pages.length,
      enabled: true,
      keepEnabled: false,
      paused: false,
      showHeaderComments: true,
      name: "New Page",
      headers: [],
      filters: [],
    });
  };

  useEffect(() => {
    const activePage = document.querySelector(".page-list-item.active");
    //@ts-ignore
    activePage?.scrollIntoView({ behavior: "instant", block: "nearest" });
  }, [currentPage]);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    setUiPreference(PAGES_LIST_COLLAPSED_KEY, next);
  };

  return (
    <div
      className={cx("pages-list", { "pages-list--collapsed": collapsed })}
      data-testid="pages-list"
    >
      <div className="pages-list__header">
        {!collapsed && <span className="pages-list__title">Pages</span>}
        <div className="pages-list__header-actions">
          {!collapsed && (
            <Button
              content="+"
              size="small"
              onClick={handleAddPage}
              ariaLabel="Add new page"
              testId="new-page"
            />
          )}
          <Button
            content={
              <CollapseArrow
                className={cx("pages-list__collapse-icon", {
                  "pages-list__collapse-icon--expanded": !collapsed,
                })}
              />
            }
            size="small"
            color="secondary"
            onClick={toggleCollapsed}
            ariaLabel={collapsed ? "Expand pages list" : "Collapse pages list"}
            title={collapsed ? "Expand pages list" : "Collapse pages list"}
            testId="toggle-pages-list"
          />
        </div>
      </div>
      {pages.map((page) => (
        <PageListItem
          key={page.id}
          page={page}
          collapsed={collapsed}
          active={page.id === currentPage.id}
          backgroundActive={page.keepEnabled}
          paused={!!page.paused}
          onClick={changeSelectedPage}
          onContextMenu={(event) => {
            event.preventDefault();
            setContextMenu({ pageId: page.id, x: event.clientX, y: event.clientY });
          }}
        />
      ))}
      <PageContextMenu
        page={contextMenuPage}
        visible={!!contextMenu}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        onClose={() => setContextMenu(null)}
      />
    </div>
  );
};

const PageListItem = ({
  page,
  collapsed,
  active,
  backgroundActive,
  paused,
  onClick,
  onContextMenu,
}: {
  page: Page;
  collapsed: boolean;
  active: boolean;
  backgroundActive: boolean;
  paused: boolean;
  onClick: (id: number) => void;
  onContextMenu: MouseEventHandler<HTMLDivElement>;
}) => {
  const initial = page.name.charAt(0).toUpperCase();

  return (
    <div
      className={cx("page-list-item", {
        background: backgroundActive,
        active,
        paused,
        "page-list-item--collapsed": collapsed,
      })}
      onClick={() => onClick(page.id)}
      onContextMenu={onContextMenu}
      data-testid="page-list-item"
      data-page-id={page.id}
      title={paused ? `${page.name} (paused)` : page.name}
    >
      <div
        className={cx("page-list-item__background__indicator", {
          active: backgroundActive,
        })}
      ></div>
      {collapsed ? (
        <span className="page-list-item__initial">{initial}</span>
      ) : (
        <>
          <h3>{page.name}</h3>
          {paused && (
            <Pause className="page-list-item__paused-icon" aria-label="Paused" />
          )}
        </>
      )}
    </div>
  );
};
