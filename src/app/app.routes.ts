import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./home').then(m => m.Home), title: 'awdlab account' },
  { path: 'login', loadComponent: () => import('./login').then(m => m.Login), title: 'Sign in · awdlab' },
  { path: 'auth/callback', loadComponent: () => import('./callback').then(m => m.Callback), title: 'Signing in · awdlab' },
  { path: '**', redirectTo: '' },
];
