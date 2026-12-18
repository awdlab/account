import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./home').then(m => m.Home), title: 'awdlab account' },
  { path: 'login', loadComponent: () => import('./login').then(m => m.Login), title: 'Sign in · awdlab' },
  { path: 'handle', loadComponent: () => import('./handle').then(m => m.Handle), title: 'Pick your handle · awdlab' },
  { path: 'auth/callback', loadComponent: () => import('./callback').then(m => m.Callback), title: 'Signing in · awdlab' },
  { path: 'recover', loadComponent: () => import('./recover').then(m => m.Recover), title: 'Get your account back · awdlab' },
  { path: 'admin', loadComponent: () => import('./admin').then(m => m.Admin), title: 'Recovery requests · awdlab' },
  { path: '**', redirectTo: '' },
];
