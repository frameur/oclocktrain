import React, { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import axios from 'axios'
import { parseUTCDate, getFullMinutes, calculateDelay } from './Utils'
import Stops from './Stops'

function Departures() {
  const { codeStation } = useParams()

  const [nextDepartures, setNextDepartures] = useState([])
console.log(nextDepartures);

  useEffect(() => {
    async function fetchData() {
      const response = await axios.get(
        `https://api.sncf.com/v1/coverage/sncf/stop_areas/${encodeURIComponent(
          codeStation
        )}/departures`,
        {
          headers: {
            Authorization: `${import.meta.env.VITE_API_KEY}`,
          },
        }
      )

      const nextDeparturesAPI = response.data.departures.map((departure) => ({
        id: departure.links.find((l) => l.type === 'vehicle_journey')?.id,
        operator: '',
        transportationMode: departure.display_informations.network,
        trainNumber: departure.display_informations.headsign,
        baseDepartureTime: parseUTCDate(
          departure.stop_date_time.base_departure_date_time
        ),
        realDepartureTime: parseUTCDate(
          departure.stop_date_time.departure_date_time
        ),
        destination: departure.display_informations.direction.split(' (')[0],
      }))

      setNextDepartures(nextDeparturesAPI)
    }

    fetchData()
  }, [codeStation])

  const [isTimeDisplayed, setIsTimeDisplayed] = useState(true)

  useEffect(() => {
    const interval = setInterval(() => {
      setIsTimeDisplayed((prevIsTimeDisplayed) => !prevIsTimeDisplayed)
    }, 2000)

    return () => {
      clearInterval(interval)
    }
  }, [])

  return (
    <div className="departures">
      {nextDepartures.map((departure, index) => (
        <div
          key={`${departure.id}-${index}`}
          className={`departure ${index % 2 ? '' : 'departure--light'}`}
        >
          <p className="departure__operator">{departure.operator}</p>
          <p className="departure__train-type">
            {departure.transportationMode}
          </p>
          <p className="departure__train-number">{departure.trainNumber}</p>
          <p
            className={`departure__time ${
              isTimeDisplayed ? '' : 'departure__time--disappear'
            }`}
          >
            {departure.baseDepartureTime.getHours()}h
            {getFullMinutes(departure.baseDepartureTime)}
          </p>
          <p
            className={`departure__delay ${
              isTimeDisplayed ? 'departure__delay--disappear' : ''
            }`}
          >
            {calculateDelay(
              departure.baseDepartureTime,
              departure.realDepartureTime
            )}
          </p>
          <p className="departure__destination">{departure.destination}</p>
          <Stops idDeparture={departure.id} />
        </div>
      ))}
    </div>
  )
}

export default Departures
