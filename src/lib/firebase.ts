import { initializeApp } from 'firebase/app';
import { getDatabase } from 'firebase/database';

const firebaseConfig = {
  apiKey: 'AIzaSyBPDiY7gBw9awHiYqHhVY-Nz4SofpNo13k',
  authDomain: 'not-your-buisness.firebaseapp.com',
  databaseURL: 'https://not-your-buisness-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'not-your-buisness',
  storageBucket: 'not-your-buisness.firebasestorage.app',
  messagingSenderId: '753409515249',
  appId: '1:753409515249:web:b5416d7d67ec8f2f421350',
  measurementId: 'G-SH0PWYKD2T',
};

const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
