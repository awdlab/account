import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./home').then(m => m.Home), title: 'awdlab account' },
  { path: 'login', loadComponent: () => import('./login').then(m => m.Login), title: 'Sign in · awdlab' },
  { path: 'email', loadComponent: () => import('./email').then(m => m.Email), title: 'Your email · awdlab' },
  { path: 'handle', loadComponent: () => import('./handle').then(m => m.Handle), title: 'Pick your handle · awdlab' },
  { path: 'auth/callback', loadComponent: () => import('./callback').then(m => m.Callback), title: 'Signing in · awdlab' },
  { path: 'recover', loadComponent: () => import('./recover').then(m => m.Recover), title: 'Get your account back · awdlab' },
  { path: 'terms', loadComponent: () => import('./terms').then(m => m.Terms), title: 'Terms · awdlab' },
  { path: 'terms/:doc', loadComponent: () => import('./legal').then(m => m.Legal), data: { page: 'terms' }, title: 'Terms · awdlab' },
  { path: 'privacy', loadComponent: () => import('./legal').then(m => m.Legal), data: { page: 'privacy' }, title: 'Privacy · awdlab' },
  { path: 'impressum', loadComponent: () => import('./legal').then(m => m.Legal), data: { page: 'impressum' }, title: 'Impressum · awdlab' },
  { path: 'admin', loadComponent: () => import('./admin').then(m => m.Admin), title: 'Admin · awdlab' },
  { path: '**', redirectTo: '' },
];
