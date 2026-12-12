import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { serverUrl } from './server.config';
import { Role } from './models';

export interface ManagedUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  /** God mode granted (admin tiers always have it, so it is false for them). */
  godMode?: boolean;
}

@Injectable({ providedIn: 'root' })
export class AdminService {
  constructor(private http: HttpClient, private auth: AuthService) {}

  private authHeaders(): HttpHeaders {
    return new HttpHeaders({ Authorization: `Bearer ${this.auth.token}` });
  }

  async listUsers(): Promise<ManagedUser[]> {
    const result = await firstValueFrom(
      this.http.get<{ users: ManagedUser[] }>(`${serverUrl()}/api/admin/users`, { headers: this.authHeaders() })
    );
    return result.users;
  }

  async createPlayer(username: string, password: string, displayName: string): Promise<ManagedUser> {
    const result = await firstValueFrom(
      this.http.post<{ user: ManagedUser }>(
        `${serverUrl()}/api/admin/users`,
        { username, password, displayName },
        { headers: this.authHeaders() }
      )
    );
    return result.user;
  }

  async deletePlayer(userId: string): Promise<void> {
    await firstValueFrom(
      this.http.post(`${serverUrl()}/api/admin/users/delete`, { userId }, { headers: this.authHeaders() })
    );
  }

  async setGodMode(userId: string, on: boolean): Promise<void> {
    await firstValueFrom(
      this.http.post(`${serverUrl()}/api/admin/users/god-mode`, { userId, on }, { headers: this.authHeaders() })
    );
  }

  async changePlayerPassword(userId: string, newPassword: string): Promise<void> {
    await firstValueFrom(
      this.http.post(
        `${serverUrl()}/api/admin/users/password`,
        { userId, newPassword },
        { headers: this.authHeaders() }
      )
    );
  }
}
