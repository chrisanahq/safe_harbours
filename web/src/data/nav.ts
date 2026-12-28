// The site's menus. Editors change the top menu and the footer's links under
// Pages → Menu (lib/menu.ts); what is here is what those start from. The social
// links are only here.
import { site } from './site';

/** One line of a menu, as it is stored. */
export interface MenuEntry {
  label: string;
  href: string;
  /** Sits under the item above it. */
  under?: boolean;
}
export interface MenuData {
  /** The top menu, on computers and phones. The last one is drawn as the yellow button. */
  main: MenuEntry[];
  footer: MenuEntry[];
}

/** One item as SiteNav draws it. */
export interface NavItem {
  label: string;
  href: string;
  id?: string;
  /** The <li> class, without the marks for the current page. */
  liClass: string;
  rel?: string;
  children?: NavItem[];
}

export const startingMenu: MenuData = {
  main: [
    { label: 'About Fostering', href: '/about-fostering' },
    { label: 'Become a Foster Parent', href: '/become-a-foster-parent' },
    { label: 'Our Story', href: '/our-story' },
    { label: 'Our Impact', href: '/our-impact', under: true },
    { label: 'Careers', href: '/careers' },
    { label: 'Program Description', href: '/program-description' },
    { label: 'Complaints', href: '/program-description/complaints', under: true },
    { label: 'Resources', href: '/resources' },
    { label: 'Contact Us', href: '/contact-us' },
  ],
  footer: [
    { label: 'About Fostering', href: '/about-fostering' },
    { label: 'Become a Foster Parent', href: '/become-a-foster-parent' },
    { label: 'Careers', href: '/careers' },
    { label: 'Resources', href: '/resources' },
    { label: 'Files', href: 'https://files.safeharbours.ca' },
    { label: 'Terms & Conditions', href: '/terms-conditions' },
    { label: 'Privacy Policy', href: '/privacy-policy' },
  ],
};

export const socialMenu: NavItem[] = [
  { label: 'LinkedIn', href: 'https://ca.linkedin.com/company/safe-harbours-family-treatment-homes?trk=public_profile_topcard-current-company', liClass: 'menu-item' },
  { label: 'Facebook', href: 'https://www.facebook.com/profile.php?id=100081716174450', liClass: 'menu-item' },
  { label: 'Instagram', href: site.social.instagram, liClass: 'menu-item' },
];

// Normalise a path/href for active-state comparison (strip index.html, .html,
// and trailing slash — matching ThemeLayout's cleanPath handling).
export function normalizePath(p: string): string {
  return p.replace(/\/index\.html$/, '/').replace(/\.html$/, '').replace(/\/+$/, '') || '/';
}
