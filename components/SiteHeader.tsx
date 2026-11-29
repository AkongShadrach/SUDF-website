"use client";

import { useState } from "react";

const desktopLinks = [
  ["About", "/#about"],
  ["Our Work", "/#programs"],
  ["Events", "/events"],
  ["Resources", "/#resources"],
  ["Meet Our Team", "/team"],
  ["Contact", "/contact"],
  ["Become a Volunteer", "/volunteer"],
];

const mobileLinks = [
  ["Home", "/"],
  ["Events", "/events"],
  ["Stories & Impact", "/field-stories"],
  ["About Us", "/#about"],
  ["Meet Our Team", "/team"],
  ["Contact", "/contact"],
];

export default function SiteHeader() {
  const [open, setOpen] = useState(false);

  const closeMenu = () => setOpen(false);

  return (
    <header className="site-header">
      <a className="brand" href="/" aria-label="SUDF home" onClick={() => { closeMenu(); window.scrollTo(0, 0); }}>
        <img className="brand-logo" src="/sudf-logo-horizontal.png" alt="Sylvester Ujong Diabetes Foundation" />
      </a>

      <nav className="desktop-nav" aria-label="Main navigation">
        {desktopLinks.map(([label, href]) => (
          <a
            key={href}
            href={href}
            className={label === "Become a Volunteer" ? "button button-volunteer nav-volunteer" : undefined}
          >
            {label}
          </a>
        ))}
        <a className="nav-donate" href="/donate-support">Donate / Support</a>
      </nav>

      <button
        className="mobile-menu-toggle"
        type="button"
        aria-label={open ? "Close navigation menu" : "Open navigation menu"}
        aria-expanded={open}
        aria-controls="mobile-navigation"
        onClick={() => setOpen((value) => !value)}
      >
        <span className={open ? "menu-icon is-open" : "menu-icon"} aria-hidden="true">
          <span /><span /><span />
        </span>
      </button>

      <nav
        id="mobile-navigation"
        className={open ? "mobile-nav is-open" : "mobile-nav"}
        aria-label="Mobile navigation"
        hidden={!open}
      >
        {mobileLinks.map(([label, href]) => (
          <a key={href} href={href} onClick={closeMenu}>
            {label}
          </a>
        ))}
        <a className="mobile-volunteer-link button button-volunteer" href="/volunteer" onClick={closeMenu}>
          Become a Volunteer
        </a>
        <a className="mobile-donate-link button button-gold" href="/donate-support" onClick={closeMenu}>
          Donate / Support
        </a>
      </nav>
    </header>
  );
}
