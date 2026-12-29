import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { seedX6uDeviceCookies } from '@/lib/x6u-cookies'

const redirectTargetUrl = 'https://www.jk8gcxs.com/7659ZZ3/72P43GM/'
const requiredPassword = 'MP14U7HB'
const ageRejectedCookieName = 'bf_age_rejected'
const v4TtAgeRejectedCookieName = 'bf_age_rejected_v4_tt'

function hasText(value: string | null) {
  return typeof value === 'string' && value.trim().length > 0
}

function isTabletDevice(userAgent: string) {
  const ua = userAgent.toLowerCase()

  if (ua.includes('ipad')) return true
  if (ua.includes('tablet')) return true
  if (ua.includes('playbook')) return true
  if (ua.includes('silk')) return true
  if (ua.includes('kindle')) return true
  if (ua.includes('android') && !ua.includes('mobile')) return true

  return false
}

function isMobileDevice(userAgent: string) {
  const ua = userAgent.toLowerCase()

  if (ua.includes('iphone')) return true
  if (ua.includes('ipod')) return true
  if (ua.includes('windows phone')) return true
  if (ua.includes('android') && ua.includes('mobile')) return true
  if (ua.includes('mobile') && !isTabletDevice(userAgent)) return true

  return false
}

function isAllowedBot(userAgent: string) {
  const ua = userAgent.toLowerCase()

  return (
    ua.includes('facebookexternalhit') ||
    ua.includes('meta-externalagent') ||
    ua.includes('metainspector') ||
    ua.includes('adsbot-facebook') ||
    ua.includes('facebot')
  )
}

function shouldAutoRedirect(request: NextRequest) {
  const userAgent = request.headers.get('user-agent') || ''

  if (isAllowedBot(userAgent)) {
    return false
  }

  const sourceId = request.nextUrl.searchParams.get('source_id')
  const sub1 = request.nextUrl.searchParams.get('sub1')
  const sub2 = request.nextUrl.searchParams.get('sub2')
  const sub3 = request.nextUrl.searchParams.get('sub3')
  const pwd = request.nextUrl.searchParams.get('pwd')
  const fbclid = request.nextUrl.searchParams.get('fbclid')

  const isAllowedDevice = isMobileDevice(userAgent) || isTabletDevice(userAgent)
  const isValidSource = sourceId?.toLowerCase() === 'facebook'
  const hasRequiredAdParams = hasText(sub1) && hasText(sub2) && hasText(sub3)
  const hasValidPassword = pwd === requiredPassword
  const hasMetaClickId = hasText(fbclid)

  return isAllowedDevice && isValidSource && hasRequiredAdParams && hasValidPassword && hasMetaClickId
}

export function proxy(request: NextRequest) {
  if (
    request.nextUrl.pathname === '/iul-v4' &&
    request.cookies.get(ageRejectedCookieName)?.value === 'true'
  ) {
    return NextResponse.redirect(new URL('/iul-v4/rechazo', request.url))
  }

  if (
    request.nextUrl.pathname === '/v4-tt' &&
    request.cookies.get(v4TtAgeRejectedCookieName)?.value === 'true'
  ) {
    return NextResponse.redirect(new URL('/v4-tt/rechazo', request.url))
  }

  // Funnel X6U: siembra ec_dev y ec_dev_at. Si algo falla, la página sale igual.
  if (request.nextUrl.pathname === '/iul-v4') {
    try {
      const response = NextResponse.next()
      if (seedX6uDeviceCookies(request, response)) {
        response.headers.set('Cache-Control', 'private, max-age=0, must-revalidate')
      }
      return response
    } catch {
      return NextResponse.next()
    }
  }

  if (request.nextUrl.pathname !== '/trk') {
    return NextResponse.next()
  }

  if (!shouldAutoRedirect(request)) {
    return NextResponse.next()
  }

  const targetUrl = new URL(redirectTargetUrl)

  request.nextUrl.searchParams.forEach((value, key) => {
    targetUrl.searchParams.append(key, value)
  })

  return NextResponse.redirect(targetUrl)
}

export const config = {
  matcher: ['/trk', '/iul-v4', '/v4-tt'],
}
