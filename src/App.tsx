import { lazy, Suspense, useCallback, useState } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import CartDrawer from './components/CartDrawer'
import Footer from './components/Footer'
import Navbar from './components/Navbar'
import ScrollToTop from './components/ScrollToTop'
import SearchOverlay from './components/SearchOverlay'
import SeoManager from './components/SeoManager'
import TawkToWidget from './components/TawkToWidget'
import { AuthProvider } from './context/AuthContext'
import { CartProvider } from './context/CartContext'
import { CatalogProvider } from './context/CatalogContext'
import { CurrencyProvider } from './context/CurrencyContext'
import AboutPage from './pages/AboutPage'
import AccountPage from './pages/AccountPage'
import CheckoutPage from './pages/CheckoutPage'
import CollectionsPage from './pages/CollectionsPage'
import ContactPage from './pages/ContactPage'
import HomePage from './pages/HomePage'
import LookbookPage from './pages/LookbookPage'
import NotFoundPage from './pages/NotFoundPage'
import OrderConfirmedPage from './pages/OrderConfirmedPage'
import ProductPage from './pages/ProductPage'
import RestoreCartPage from './pages/RestoreCartPage'

// Loaded only when visiting /admin, so shoppers never download it.
const AdminApp = lazy(() => import('./admin/AdminApp'))

function Store() {
  const [searchOpen, setSearchOpen] = useState(false)
  const closeSearch = useCallback(() => setSearchOpen(false), [])

  return (
    <CurrencyProvider>
    <CatalogProvider>
      <CartProvider>
      <AuthProvider>
        <div className="relative min-h-screen bg-shreem-cream">
          <SeoManager />
          <Navbar onSearch={() => setSearchOpen(true)} />
          <main>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/collections" element={<CollectionsPage />} />
              <Route path="/product/:id" element={<ProductPage />} />
              <Route path="/checkout" element={<CheckoutPage />} />
              <Route path="/cart/restore" element={<RestoreCartPage />} />
              <Route path="/order-confirmed" element={<OrderConfirmedPage />} />
              <Route path="/account" element={<AccountPage />} />
              <Route path="/account/orders/:orderNumber" element={<AccountPage />} />
              <Route path="/account/:section" element={<AccountPage />} />
              <Route path="/lookbook" element={<LookbookPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/contact" element={<ContactPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </main>
          <Footer />
          <CartDrawer />
          <SearchOverlay open={searchOpen} onClose={closeSearch} />
        </div>
      </AuthProvider>
      </CartProvider>
    </CatalogProvider>
    </CurrencyProvider>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <TawkToWidget />
      <Routes>
        <Route
          path="/admin/*"
          element={
            <Suspense fallback={<div className="min-h-screen bg-shreem-cream" />}>
              <AdminApp />
            </Suspense>
          }
        />
        <Route path="*" element={<Store />} />
      </Routes>
    </BrowserRouter>
  )
}
